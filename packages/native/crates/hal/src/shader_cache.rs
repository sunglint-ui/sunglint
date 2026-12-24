//! Persistent hard-disk shader binary cache and packaged shader-pack loader.
//!
//! Stores compiled shader binaries (`MetalLib` / `MslSource`, `DXIL` / `DXBC`,
//! `SPIR-V`, and Vulkan `VkPipelineCache`) in the platform cache directory so
//! shaders deferred at build time (when a platform compiler is absent) or
//! registered dynamically (`PaintShader`, `CustomPass`, `Compute`) compile once
//! on first run and load directly from disk on subsequent startups.

use std::{
    fs,
    io::Write as _,
    path::{Path, PathBuf},
    rc::Rc,
    sync::atomic::{AtomicU64, Ordering},
};

use wgpu_hal as hal;

use crate::{
    node_api::Result,
    platform as gpu,
    resources::{Owned, shader_input},
};

const CACHE_MAGIC: &[u8; 4] = b"NSHC";
const CACHE_VERSION: u32 = 1;
const PACK_MAGIC: &[u8; 4] = b"NSPK";
const PACK_VERSION: u32 = 2;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
#[repr(u8)]
pub(crate) enum PackShaderStage {
    Paint = 1,
    Backdrop = 2,
}

impl PackShaderStage {
    fn from_byte(byte: u8) -> Option<Self> {
        match byte {
            1 => Some(Self::Paint),
            2 => Some(Self::Backdrop),
            _ => None,
        }
    }
}

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(1);

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
#[repr(u8)]
pub(crate) enum BinaryFormat {
    MetalLib = 1,
    MslSource = 2,
    DxBytecode = 3,
    SpirV = 4,
}

impl BinaryFormat {
    fn from_byte(byte: u8) -> Option<Self> {
        match byte {
            1 => Some(Self::MetalLib),
            2 => Some(Self::MslSource),
            3 => Some(Self::DxBytecode),
            4 => Some(Self::SpirV),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct CachedShader {
    pub format: BinaryFormat,
    pub vertex_entry: String,
    pub fragment_entry: String,
    pub compute_entry: String,
    pub workgroup_size: [u32; 3],
    pub metadata: Vec<u8>,
    /// Primary binary/source: `metallib` or `msl` on Metal; `vs` bytecode/SPIR-V on DX12/Vulkan;
    /// or `cs` bytecode/SPIR-V when only compute is present.
    pub primary: Vec<u8>,
    /// Secondary binary: `fs` bytecode/SPIR-V on DX12/Vulkan when vertex+fragment are split.
    pub secondary: Vec<u8>,
    /// Optional tertiary binary: `cs` bytecode/SPIR-V when a pass bundles vs+fs+cs together.
    pub compute: Vec<u8>,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
#[repr(u8)]
pub(crate) enum PackEntryKind {
    MetalLib = 1,
    Msl = 2,
    Dxil = 3,
    Hlsl = 4,
    SpirV = 5,
    Wgsl = 6,
}

impl PackEntryKind {
    fn from_byte(byte: u8) -> Option<Self> {
        match byte {
            1 => Some(Self::MetalLib),
            2 => Some(Self::Msl),
            3 => Some(Self::Dxil),
            4 => Some(Self::Hlsl),
            5 => Some(Self::SpirV),
            6 => Some(Self::Wgsl),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct PackEntry {
    pub id: u32,
    pub stage: PackShaderStage,
    pub kind: PackEntryKind,
    pub vertex_entry: String,
    pub fragment_entry: String,
    pub primary: Vec<u8>,
    pub secondary: Vec<u8>,
    pub wgsl: String,
}

pub(crate) fn cache_dir() -> PathBuf {
    if let Some(dir) = std::env::var_os("SUNGLINT_SHADER_CACHE_DIR").filter(|v| !v.is_empty()) {
        return PathBuf::from(dir);
    }
    #[cfg(target_os = "macos")]
    if let Some(home) = std::env::var_os("HOME").filter(|v| !v.is_empty()) {
        return PathBuf::from(home)
            .join("Library")
            .join("Caches")
            .join("dev.sunglint")
            .join("shaders");
    }
    #[cfg(target_os = "windows")]
    if let Some(local) = std::env::var_os("LOCALAPPDATA")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .filter(|v| !v.is_empty())
    {
        return PathBuf::from(local).join("sunglint").join("shaders");
    }
    #[cfg(target_os = "linux")]
    if let Some(xdg) = std::env::var_os("XDG_CACHE_HOME").filter(|v| !v.is_empty()) {
        return PathBuf::from(xdg).join("sunglint").join("shaders");
    } else if let Some(home) = std::env::var_os("HOME").filter(|v| !v.is_empty()) {
        return PathBuf::from(home)
            .join(".cache")
            .join("sunglint")
            .join("shaders");
    }
    std::env::temp_dir().join("sunglint-shaders")
}

pub(crate) fn cache_key(namespace: &str, parts: &[&[u8]]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(namespace.as_bytes());
    hasher.update(&[0]);
    for part in parts {
        hasher.update(&(part.len() as u64).to_le_bytes());
        hasher.update(part);
    }
    let hex = hasher.finalize_hex();
    format!("{namespace}-{hex}")
}

pub(crate) fn load_cached_shader(key: &str) -> Option<CachedShader> {
    let path = cache_dir().join(format!("{key}.bin"));
    let bytes = fs::read(&path).ok()?;
    match decode_cache_record(&bytes) {
        Some(record) => Some(record),
        None => {
            let _ = fs::remove_file(&path);
            None
        }
    }
}

pub(crate) fn save_cached_shader(key: &str, record: &CachedShader) {
    let dir = cache_dir();
    let encoded = encode_cache_record(record);
    let _ = write_atomic(&dir.join(format!("{key}.bin")), &encoded);
}

pub(crate) fn invalidate_cached_shader(key: &str) {
    let _ = fs::remove_file(cache_dir().join(format!("{key}.bin")));
}

pub(crate) fn resolve_file_or_url_path(input: &str) -> Result<PathBuf> {
    if let Some(rest) = input.strip_prefix("file://") {
        let raw = rest.strip_prefix("localhost").unwrap_or(rest);
        let decoded = percent_decode(raw)?;
        #[cfg(target_os = "windows")]
        let normalized = if decoded.starts_with('/')
            && decoded.as_bytes().get(2) == Some(&b':')
            && decoded.as_bytes().get(1).is_some_and(u8::is_ascii_alphabetic)
        {
            &decoded[1..]
        } else {
            &decoded
        };
        #[cfg(not(target_os = "windows"))]
        let normalized = &decoded;
        return Ok(PathBuf::from(normalized));
    }
    Ok(PathBuf::from(input))
}

fn percent_decode(input: &str) -> Result<String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hi = (bytes[i + 1] as char).to_digit(16);
            let lo = (bytes[i + 2] as char).to_digit(16);
            if let (Some(h), Some(l)) = (hi, lo) {
                out.push(((h << 4) | l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    Ok(String::from_utf8(out)?)
}

fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let Some(parent) = path.parent() else {
        return Err(std::io::Error::other("Missing parent directory."));
    };
    fs::create_dir_all(parent)?;
    let seq = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let tmp = parent.join(format!(".tmp-{}-{seq}", std::process::id()));
    let result = (|| {
        let mut file = fs::File::create(&tmp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&tmp, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

pub(crate) fn encode_cache_record(record: &CachedShader) -> Vec<u8> {
    let mut out = Vec::with_capacity(64 + record.primary.len() + record.secondary.len());
    out.extend_from_slice(CACHE_MAGIC);
    out.extend_from_slice(&CACHE_VERSION.to_le_bytes());
    out.push(record.format as u8);
    push_str(&mut out, &record.vertex_entry);
    push_str(&mut out, &record.fragment_entry);
    push_str(&mut out, &record.compute_entry);
    for dim in record.workgroup_size {
        out.extend_from_slice(&dim.to_le_bytes());
    }
    push_bytes(&mut out, &record.metadata);
    push_bytes(&mut out, &record.primary);
    push_bytes(&mut out, &record.secondary);
    push_bytes(&mut out, &record.compute);
    out
}

pub(crate) fn decode_cache_record(bytes: &[u8]) -> Option<CachedShader> {
    let mut cursor = Reader::new(bytes);
    if cursor.take(4)? != CACHE_MAGIC {
        return None;
    }
    if cursor.u32()? != CACHE_VERSION {
        return None;
    }
    let format = BinaryFormat::from_byte(cursor.u8()?)?;
    let vertex_entry = cursor.str()?;
    let fragment_entry = cursor.str()?;
    let compute_entry = cursor.str()?;
    let workgroup_size = [cursor.u32()?, cursor.u32()?, cursor.u32()?];
    let metadata = cursor.bytes()?.to_vec();
    let primary = cursor.bytes()?.to_vec();
    let secondary = cursor.bytes()?.to_vec();
    let compute = cursor.bytes()?.to_vec();
    if !cursor.is_empty() {
        return None;
    }
    Some(CachedShader {
        format,
        vertex_entry,
        fragment_entry,
        compute_entry,
        workgroup_size,
        metadata,
        primary,
        secondary,
        compute,
    })
}

pub(crate) fn parse_shader_pack(bytes: &[u8]) -> Result<Vec<PackEntry>> {
    let mut cursor = Reader::new(bytes);
    if cursor.take(4) != Some(PACK_MAGIC.as_slice()) {
        return Err("Invalid shader pack magic header.".into());
    }
    let version = cursor.u32().ok_or("Truncated shader pack header.")?;
    if version != 1 && version != PACK_VERSION {
        return Err("Unsupported shader pack version.".into());
    }
    let count = cursor.u32().ok_or("Truncated shader pack header.")? as usize;
    let mut entries = Vec::with_capacity(count.min(1024));
    for _ in 0..count {
        let id = cursor.u32().ok_or("Truncated shader pack entry ID.")?;
        let stage = if version >= 2 {
            cursor
                .u8()
                .and_then(PackShaderStage::from_byte)
                .ok_or("Invalid shader pack entry stage.")?
        } else {
            PackShaderStage::Paint
        };
        let kind = cursor
            .u8()
            .and_then(PackEntryKind::from_byte)
            .ok_or("Invalid shader pack entry kind.")?;
        let vertex_entry = cursor.str().ok_or("Invalid shader pack vertex entry.")?;
        let fragment_entry = cursor.str().ok_or("Invalid shader pack fragment entry.")?;
        let primary = cursor
            .bytes()
            .ok_or("Truncated shader pack primary payload.")?
            .to_vec();
        let secondary = cursor
            .bytes()
            .ok_or("Truncated shader pack secondary payload.")?
            .to_vec();
        let wgsl_bytes = cursor
            .bytes()
            .ok_or("Truncated shader pack WGSL payload.")?;
        let wgsl = String::from_utf8(wgsl_bytes.to_vec())?;
        entries.push(PackEntry {
            id,
            stage,
            kind,
            vertex_entry,
            fragment_entry,
            primary,
            secondary,
            wgsl,
        });
    }
    if !cursor.is_empty() {
        return Err("Trailing bytes in shader pack.".into());
    }
    Ok(entries)
}

fn push_str(out: &mut Vec<u8>, value: &str) {
    push_bytes(out, value.as_bytes());
}

fn push_bytes(out: &mut Vec<u8>, value: &[u8]) {
    out.extend_from_slice(&(value.len() as u32).to_le_bytes());
    out.extend_from_slice(value);
}

struct Reader<'a> {
    rest: &'a [u8],
}

impl<'a> Reader<'a> {
    fn new(rest: &'a [u8]) -> Self {
        Self { rest }
    }
    fn is_empty(&self) -> bool {
        self.rest.is_empty()
    }
    fn take(&mut self, len: usize) -> Option<&'a [u8]> {
        let (head, tail) = self.rest.split_at_checked(len)?;
        self.rest = tail;
        Some(head)
    }
    fn u8(&mut self) -> Option<u8> {
        Some(self.take(1)?[0])
    }
    fn u32(&mut self) -> Option<u32> {
        let raw: [u8; 4] = self.take(4)?.try_into().ok()?;
        Some(u32::from_le_bytes(raw))
    }
    fn bytes(&mut self) -> Option<&'a [u8]> {
        let len = self.u32()? as usize;
        self.take(len)
    }
    fn str(&mut self) -> Option<String> {
        String::from_utf8(self.bytes()?.to_vec()).ok()
    }
}

#[cfg_attr(not(any(feature = "vulkan", target_os = "linux")), allow(dead_code))]
pub(crate) fn encode_spirv_words(words: &[u32]) -> Vec<u8> {
    let mut out = Vec::with_capacity(words.len() * 4);
    for &word in words {
        out.extend_from_slice(&word.to_le_bytes());
    }
    out
}

#[cfg_attr(not(any(feature = "vulkan", target_os = "linux")), allow(dead_code))]
pub(crate) fn decode_spirv_words(bytes: &[u8]) -> Option<Vec<u32>> {
    if !bytes.len().is_multiple_of(4) || bytes.is_empty() {
        return None;
    }
    Some(
        bytes
            .chunks_exact(4)
            .map(|chunk| u32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]))
            .collect(),
    )
}

/// Optional Vulkan `VkPipelineCache` disk persistence (no-op on Metal / DX12).
pub(crate) struct PipelineCacheStore {
    device: Rc<gpu::Device>,
    cache: Owned<gpu::PipelineCache>,
    path: Option<PathBuf>,
    saved_len: usize,
}

impl PipelineCacheStore {
    pub(crate) fn open(device: &Rc<gpu::Device>, info: &wgpu_types::AdapterInfo) -> Result<Self> {
        use hal::Device as _;

        let validation = device.pipeline_cache_validation_key();
        let path = validation.map(|uuid| {
            let key = cache_key(
                "vkpipe-v1",
                &[
                    &uuid,
                    info.name.as_bytes(),
                    &info.vendor.to_le_bytes(),
                    &info.device.to_le_bytes(),
                    info.driver.as_bytes(),
                    info.driver_info.as_bytes(),
                ],
            );
            cache_dir().join(format!("{key}.bin"))
        });
        let initial = path.as_ref().and_then(|file| fs::read(file).ok());
        let cache = match unsafe {
            device.create_pipeline_cache(&hal::PipelineCacheDescriptor {
                label: Some("sunglint-pipeline-cache"),
                data: initial.as_deref(),
            })
        } {
            Ok(raw) => raw,
            Err(_) if initial.is_some() => {
                if let Some(file) = &path {
                    let _ = fs::remove_file(file);
                }
                unsafe {
                    device.create_pipeline_cache(&hal::PipelineCacheDescriptor {
                        label: Some("sunglint-pipeline-cache"),
                        data: None,
                    })?
                }
            }
            Err(err) => return Err(err.into()),
        };
        Ok(Self {
            device: device.clone(),
            cache: Owned::new(device, cache, gpu::RawDevice::destroy_pipeline_cache),
            path,
            saved_len: initial.map_or(0, |b| b.len()),
        })
    }

    pub(crate) fn raw(&self) -> &gpu::PipelineCache {
        self.cache.raw()
    }

    pub(crate) fn flush(&mut self) {
        use hal::Device as _;
        let Some(path) = &self.path else {
            return;
        };
        let Some(bytes) = (unsafe { self.device.pipeline_cache_get_data(self.cache.raw()) }) else {
            return;
        };
        if bytes.is_empty() || bytes.len() == self.saved_len {
            return;
        }
        if write_atomic(path, &bytes).is_ok() {
            self.saved_len = bytes.len();
        }
    }
}

pub(crate) fn module_from_cached_graphics(
    device: &Rc<gpu::Device>,
    label: Option<&str>,
    cached: &CachedShader,
) -> Result<(Owned<gpu::Shader>, Option<Owned<gpu::Shader>>)> {
    match cached.format {
        #[cfg(all(target_os = "macos", not(feature = "vulkan")))]
        BinaryFormat::MetalLib => {
            let module = shader_input(
                device,
                label,
                hal::ShaderInput::MetalLib {
                    file: &cached.primary,
                    num_workgroups: metal_workgroup_entries(cached).into_iter().collect(),
                },
            )?;
            Ok((module, None))
        }
        #[cfg(all(target_os = "macos", not(feature = "vulkan")))]
        BinaryFormat::MslSource => {
            let source = std::str::from_utf8(&cached.primary)?;
            let module = shader_input(
                device,
                label,
                hal::ShaderInput::Msl {
                    shader: source,
                    num_workgroups: metal_workgroup_entries(cached).into_iter().collect(),
                },
            )?;
            Ok((module, None))
        }
        #[cfg(all(target_os = "windows", not(feature = "vulkan")))]
        BinaryFormat::DxBytecode => {
            let vertex = shader_input(
                device,
                label,
                hal::ShaderInput::Dxil {
                    shader: &cached.primary,
                },
            )?;
            let fragment = shader_input(
                device,
                label,
                hal::ShaderInput::Dxil {
                    shader: &cached.secondary,
                },
            )?;
            Ok((vertex, Some(fragment)))
        }
        #[cfg(any(feature = "vulkan", target_os = "linux"))]
        BinaryFormat::SpirV => {
            let vs_words =
                decode_spirv_words(&cached.primary).ok_or("Invalid cached vertex SPIR-V.")?;
            let fs_words =
                decode_spirv_words(&cached.secondary).ok_or("Invalid cached fragment SPIR-V.")?;
            let vertex = shader_input(device, label, hal::ShaderInput::SpirV(&vs_words))?;
            let fragment = shader_input(device, label, hal::ShaderInput::SpirV(&fs_words))?;
            Ok((vertex, Some(fragment)))
        }
        #[allow(unreachable_patterns)]
        _ => Err("Cached shader format does not match the active GPU backend.".into()),
    }
}

pub(crate) fn module_from_cached_compute(
    device: &Rc<gpu::Device>,
    label: Option<&str>,
    cached: &CachedShader,
) -> Result<Owned<gpu::Shader>> {
    let bytes = if cached.compute.is_empty() {
        &cached.primary
    } else {
        &cached.compute
    };
    match cached.format {
        #[cfg(all(target_os = "macos", not(feature = "vulkan")))]
        BinaryFormat::MetalLib => shader_input(
            device,
            label,
            hal::ShaderInput::MetalLib {
                file: bytes,
                num_workgroups: [(
                    cached.compute_entry.clone(),
                    (
                        cached.workgroup_size[0],
                        cached.workgroup_size[1],
                        cached.workgroup_size[2],
                    ),
                )]
                .into_iter()
                .collect(),
            },
        ),
        #[cfg(all(target_os = "macos", not(feature = "vulkan")))]
        BinaryFormat::MslSource => {
            let source = std::str::from_utf8(bytes)?;
            shader_input(
                device,
                label,
                hal::ShaderInput::Msl {
                    shader: source,
                    num_workgroups: [(
                        cached.compute_entry.clone(),
                        (
                            cached.workgroup_size[0],
                            cached.workgroup_size[1],
                            cached.workgroup_size[2],
                        ),
                    )]
                    .into_iter()
                    .collect(),
                },
            )
        }
        #[cfg(all(target_os = "windows", not(feature = "vulkan")))]
        BinaryFormat::DxBytecode => shader_input(device, label, hal::ShaderInput::Dxil { shader: bytes }),
        #[cfg(any(feature = "vulkan", target_os = "linux"))]
        BinaryFormat::SpirV => {
            let words = decode_spirv_words(bytes).ok_or("Invalid cached compute SPIR-V.")?;
            shader_input(device, label, hal::ShaderInput::SpirV(&words))
        }
        #[allow(unreachable_patterns)]
        _ => Err("Cached compute shader format does not match the active GPU backend.".into()),
    }
}

#[cfg(all(target_os = "macos", not(feature = "vulkan")))]
fn metal_workgroup_entries(cached: &CachedShader) -> Vec<(String, (u32, u32, u32))> {
    let mut entries = Vec::with_capacity(3);
    if !cached.vertex_entry.is_empty() {
        entries.push((cached.vertex_entry.clone(), (0, 0, 0)));
    }
    if !cached.fragment_entry.is_empty() {
        entries.push((cached.fragment_entry.clone(), (0, 0, 0)));
    }
    if !cached.compute_entry.is_empty() {
        let [x, y, z] = cached.workgroup_size;
        entries.push((cached.compute_entry.clone(), (x, y, z)));
    }
    entries
}

#[cfg(all(target_os = "macos", not(feature = "vulkan")))]
pub(crate) fn find_metal_compiler() -> Option<PathBuf> {
    use std::process::{Command, Stdio};
    use std::sync::OnceLock;

    static AVAILABLE: OnceLock<Option<PathBuf>> = OnceLock::new();
    if std::env::var_os("SUNGLINT_DISABLE_METAL_COMPILER").as_deref() == Some("1".as_ref()) {
        return None;
    }
    if let Some(path) = std::env::var_os("SUNGLINT_METAL_COMPILER").filter(|v| !v.is_empty()) {
        let candidate = PathBuf::from(path);
        if candidate.is_file()
            && Command::new(&candidate)
                .arg("--version")
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .is_ok_and(|s| s.success())
        {
            return Some(candidate);
        }
        return None;
    }
    AVAILABLE
        .get_or_init(|| {
            let xcode_metal = Path::new(
                "/Applications/Xcode.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/metal",
            );
            if xcode_metal.is_file()
                && Command::new(xcode_metal)
                    .arg("--version")
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status()
                    .is_ok_and(|s| s.success())
            {
                return Some(xcode_metal.to_path_buf());
            }
            None
        })
        .clone()
}

#[cfg(all(target_os = "macos", not(feature = "vulkan")))]
pub(crate) fn compile_msl_to_metallib(msl: &str) -> Option<Vec<u8>> {
    use std::process::Command;

    let metal = find_metal_compiler()?;
    let seq = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let scratch = std::env::temp_dir().join(format!("sunglint-metal-{}-{seq}", std::process::id()));
    let _ = fs::create_dir_all(&scratch);
    let result = (|| -> Option<Vec<u8>> {
        let msl_path = scratch.join("shader.metal");
        let air_path = scratch.join("shader.air");
        let lib_path = scratch.join("shader.metallib");
        fs::write(&msl_path, msl).ok()?;
        let air = Command::new(&metal)
            .args([
                "-std=metal3.1",
                "-mmacosx-version-min=14.0",
                "-fpreserve-invariance",
                "-Wno-unused-variable",
                "-c",
            ])
            .arg(&msl_path)
            .arg("-o")
            .arg(&air_path)
            .status()
            .ok()?;
        if !air.success() {
            return None;
        }
        let lib = Command::new(&metal)
            .arg("-o")
            .arg(&lib_path)
            .arg(&air_path)
            .status()
            .ok()?;
        if !lib.success() {
            return None;
        }
        fs::read(&lib_path).ok()
    })();
    let _ = fs::remove_dir_all(&scratch);
    result
}

#[cfg(all(target_os = "macos", not(feature = "vulkan")))]
pub(crate) fn compile_stage_to_msl_or_metallib(
    module: &naga::Module,
    info: &naga::valid::ModuleInfo,
    stages: &[(naga::ShaderStage, &str)],
    entries: &[wgpu_types::BindGroupLayoutEntry],
) -> Result<(Vec<u8>, BinaryFormat, Vec<(String, [u32; 3])>)> {
    use naga::back::msl::{self, BindTarget, EntryPointResources};
    use naga::proc::{BoundsCheckPolicies, BoundsCheckPolicy};
    use wgpu_types as wgt;

    let mut per_entry_point_map = msl::EntryPointResourceMap::default();
    let has_storage = entries.iter().any(|entry| {
        matches!(
            entry.ty,
            wgt::BindingType::Buffer {
                ty: wgt::BufferBindingType::Storage { .. },
                ..
            }
        )
    });
    for &(stage, entry_name) in stages {
        let mut resources = EntryPointResources::default();
        let mut buffers = 0u8;
        let mut textures = 0u8;
        let mut samplers = 0u8;
        for entry in entries {
            let mut target = BindTarget::default();
            match entry.ty {
                wgt::BindingType::Buffer { ty, .. } => {
                    target.buffer = Some(buffers);
                    buffers += 1;
                    if let wgt::BufferBindingType::Storage { read_only } = ty {
                        target.mutable = !read_only;
                    }
                }
                wgt::BindingType::Texture { .. } => {
                    target.texture = Some(textures);
                    textures += 1;
                }
                wgt::BindingType::StorageTexture { access, .. } => {
                    target.texture = Some(textures);
                    textures += 1;
                    target.mutable = !matches!(access, wgt::StorageTextureAccess::ReadOnly);
                }
                wgt::BindingType::Sampler(_) => {
                    target.sampler = Some(msl::BindSamplerTarget::Resource(samplers));
                    samplers += 1;
                }
                _ => return Err("Unsupported binding in Metal shader translation.".into()),
            }
            resources.resources.insert(
                naga::ResourceBinding {
                    group: 0,
                    binding: entry.binding,
                },
                target,
            );
        }
        if has_storage || stage == naga::ShaderStage::Vertex {
            resources.sizes_buffer = Some(buffers);
        }
        per_entry_point_map.insert(entry_name.to_owned(), resources);
    }

    let options = msl::Options {
        lang_version: (3, 1),
        fake_missing_bindings: false,
        per_entry_point_map,
        bounds_check_policies: BoundsCheckPolicies {
            index: BoundsCheckPolicy::Restrict,
            buffer: BoundsCheckPolicy::Restrict,
            image_load: BoundsCheckPolicy::Restrict,
            binding_array: BoundsCheckPolicy::Unchecked,
        },
        ..Default::default()
    };

    // If multiple stages share one library (e.g. vs + fs), translate them together in one MSL unit.
    if stages.len() > 1 {
        return translate_multi_stage_msl(module, info, stages, &options);
    }

    let &(stage, entry_name) = stages.first().ok_or("Expected at least one shader stage.")?;
    let (stage_module, stage_info) = naga::back::pipeline_constants::process_overrides(
        module,
        info,
        Some((stage, entry_name)),
        &Default::default(),
    )?;
    let wg_size = stage_module
        .entry_points
        .first()
        .map_or([0, 0, 0], |ep| ep.workgroup_size);
    let (source, translation) = msl::write_string(
        &stage_module,
        &stage_info,
        &options,
        &msl::PipelineOptions {
            entry_point: Some((stage, entry_name.to_owned())),
            ..Default::default()
        },
    )?;
    let resolved_name = translation
        .entry_point_names
        .into_iter()
        .next()
        .transpose()
        .map_err(|e| format!("MSL entry translation failed: {e:?}"))?
        .ok_or("Missing translated MSL entry point.")?;
    let translated_entries = vec![(resolved_name, wg_size)];

    if let Some(metallib) = compile_msl_to_metallib(&source) {
        return Ok((metallib, BinaryFormat::MetalLib, translated_entries));
    }
    Ok((
        source.into_bytes(),
        BinaryFormat::MslSource,
        translated_entries,
    ))
}

#[cfg(all(target_os = "macos", not(feature = "vulkan")))]
fn translate_multi_stage_msl(
    module: &naga::Module,
    _info: &naga::valid::ModuleInfo,
    stages: &[(naga::ShaderStage, &str)],
    options: &naga::back::msl::Options,
) -> Result<(Vec<u8>, BinaryFormat, Vec<(String, [u32; 3])>)> {
    use naga::back::msl;

    // Filter a cloned module down to just the requested stages so unused stages don't collide.
    let mut filtered = module.clone();
    filtered.entry_points.retain(|ep| {
        stages
            .iter()
            .any(|&(stage, name)| ep.stage == stage && ep.name == name)
    });
    let filtered_info = naga::valid::Validator::new(
        naga::valid::ValidationFlags::all(),
        naga::valid::Capabilities::empty(),
    )
    .validate(&filtered)?;
    let (filtered, filtered_info) = naga::back::pipeline_constants::process_overrides(
        &filtered,
        &filtered_info,
        None,
        &Default::default(),
    )?;
    let (source, translation) = msl::write_string(
        &filtered,
        &filtered_info,
        options,
        &msl::PipelineOptions::default(),
    )?;
    let mut out = Vec::new();
    for &(stage, name) in stages {
        let pos = filtered
            .entry_points
            .iter()
            .position(|ep| ep.stage == stage && ep.name == name)
            .ok_or("Missing Metal stage entry point.")?;
        let resolved = translation.entry_point_names[pos]
            .as_ref()
            .map_err(|e| format!("MSL entry translation failed: {e:?}"))?
            .clone();
        out.push((resolved, filtered.entry_points[pos].workgroup_size));
    }
    if let Some(metallib) = compile_msl_to_metallib(&source) {
        return Ok((metallib, BinaryFormat::MetalLib, out));
    }
    Ok((source.into_bytes(), BinaryFormat::MslSource, out))
}

#[cfg(all(target_os = "windows", not(feature = "vulkan")))]
pub(crate) fn compile_stage_to_dx_bytecode(
    module: &naga::Module,
    _info: &naga::valid::ModuleInfo,
    stages: &[(naga::ShaderStage, &str)],
    entries: &[wgpu_types::BindGroupLayoutEntry],
    prefer_dxil: bool,
) -> Result<Vec<Vec<u8>>> {
    let build_for = |model: naga::back::hlsl::ShaderModel, dxil: bool| -> Result<Vec<Vec<u8>>> {
        use naga::back::hlsl;
        use wgpu_types as wgt;

        let mut cbv = 0u32;
        let mut srv = 0u32;
        let mut uav = 0u32;
        let mut options = hlsl::Options {
            shader_model: model,
            fake_missing_bindings: false,
            ..Default::default()
        };
        for entry in entries {
            let reg = match entry.ty {
                wgt::BindingType::Buffer {
                    ty: wgt::BufferBindingType::Uniform,
                    ..
                } => &mut cbv,
                wgt::BindingType::Buffer {
                    ty: wgt::BufferBindingType::Storage { read_only: true },
                    ..
                }
                | wgt::BindingType::Texture { .. } => &mut srv,
                wgt::BindingType::Buffer {
                    ty: wgt::BufferBindingType::Storage { read_only: false },
                    ..
                }
                | wgt::BindingType::StorageTexture { .. } => &mut uav,
                _ => return Err("Unsupported binding in D3D12 shader translation.".into()),
            };
            options.binding_map.insert(
                naga::ResourceBinding {
                    group: 0,
                    binding: entry.binding,
                },
                hlsl::BindTarget {
                    register: *reg,
                    ..Default::default()
                },
            );
            *reg += 1;
        }
        options.special_constants_binding = Some(hlsl::BindTarget {
            register: cbv,
            ..Default::default()
        });
        let mut filtered = module.clone();
        filtered.entry_points.retain(|ep| {
            stages
                .iter()
                .any(|&(stage, name)| ep.stage == stage && ep.name == name)
        });
        let filtered_info = naga::valid::Validator::new(
            naga::valid::ValidationFlags::all(),
            naga::valid::Capabilities::empty(),
        )
        .validate(&filtered)?;
        let (filtered, filtered_info) = naga::back::pipeline_constants::process_overrides(
            &filtered,
            &filtered_info,
            None,
            &Default::default(),
        )?;
        let frag_ep = stages
            .iter()
            .find(|&&(stage, _)| stage == naga::ShaderStage::Fragment)
            .and_then(|&(_, name)| hlsl::FragmentEntryPoint::new(&filtered, name));
        let mut source = String::new();
        let reflection =
            hlsl::Writer::new(&mut source, &options, &hlsl::PipelineOptions::default()).write(
                &filtered,
                &filtered_info,
                frag_ep.as_ref(),
            )?;
        let mut blobs = Vec::with_capacity(stages.len());
        for &(stage, name) in stages {
            let pos = filtered
                .entry_points
                .iter()
                .position(|ep| ep.stage == stage && ep.name == name)
                .ok_or("Missing HLSL stage entry point.")?;
            let ep_name = reflection.entry_point_names[pos]
                .as_ref()
                .map_err(|e| format!("HLSL entry translation failed: {e:?}"))?;
            let (p6, p5) = match stage {
                naga::ShaderStage::Vertex => ("vs_6_0", "vs_5_1"),
                naga::ShaderStage::Fragment => ("ps_6_0", "ps_5_1"),
                naga::ShaderStage::Compute => ("cs_6_0", "cs_5_0"),
                _ => return Err("Unsupported HLSL shader stage.".into()),
            };
            let bytes = if dxil {
                compile_with_dxc_dll(&source, ep_name, p6)?
            } else {
                compile_with_fxc_dll(&source, ep_name, p5)?
            };
            blobs.push(bytes);
        }
        Ok(blobs)
    };

    if prefer_dxil && let Ok(blobs) = build_for(naga::back::hlsl::ShaderModel::V6_0, true) {
        return Ok(blobs);
    }
    build_for(naga::back::hlsl::ShaderModel::V5_1, false)
}

#[cfg(any(feature = "vulkan", target_os = "linux"))]
pub(crate) fn compile_stage_to_spirv(
    module: &naga::Module,
    info: &naga::valid::ModuleInfo,
    stages: &[(naga::ShaderStage, &str)],
    entries: &[wgpu_types::BindGroupLayoutEntry],
) -> Result<Vec<Vec<u8>>> {
    use naga::back::spv;
    use naga::proc::{BoundsCheckPolicies, BoundsCheckPolicy};

    let mut options = spv::Options {
        flags: spv::WriterFlags::FORCE_POINT_SIZE,
        fake_missing_bindings: false,
        bounds_check_policies: BoundsCheckPolicies {
            index: BoundsCheckPolicy::Restrict,
            buffer: BoundsCheckPolicy::Restrict,
            image_load: BoundsCheckPolicy::Restrict,
            binding_array: BoundsCheckPolicy::Unchecked,
        },
        ..Default::default()
    };
    // wgpu-hal numbers a layout's descriptors by position, so WGSL bindings 0 and 2 become 0 and 1.
    // It only renumbers shaders it translates itself, so these must already match.
    for (index, entry) in entries.iter().enumerate() {
        options.binding_map.insert(
            naga::ResourceBinding {
                group: 0,
                binding: entry.binding,
            },
            spv::BindingInfo {
                descriptor_set: 0,
                binding: index as u32,
                binding_array_size: None,
            },
        );
    }
    let mut blobs = Vec::with_capacity(stages.len());
    for &(stage, name) in stages {
        let (stage_module, stage_info) = naga::back::pipeline_constants::process_overrides(
            module,
            info,
            Some((stage, name)),
            &Default::default(),
        )?;
        let words = spv::write_vec(&stage_module, &stage_info, &options, None)?;
        blobs.push(encode_spirv_words(&words));
    }
    Ok(blobs)
}

#[cfg(all(target_os = "windows", not(feature = "vulkan")))]
pub(crate) fn compile_hlsl_to_bytecode(
    hlsl: &str,
    entry: &str,
    target_profile_6_0: &str,
    target_profile_5_1: &str,
    use_dxil: bool,
) -> Result<Vec<u8>> {
    if use_dxil {
        if let Ok(bytes) = compile_with_dxc_dll(hlsl, entry, target_profile_6_0) {
            return Ok(bytes);
        }
    }
    compile_with_fxc_dll(hlsl, entry, target_profile_5_1)
}

#[cfg(all(target_os = "windows", not(feature = "vulkan")))]
fn compile_with_fxc_dll(hlsl: &str, entry: &str, profile: &str) -> Result<Vec<u8>> {
    use std::ffi::{CString, c_void};

    type D3DCompileFn = unsafe extern "system" fn(
        *const c_void,
        usize,
        *const u8,
        *const c_void,
        *mut c_void,
        *const u8,
        *const u8,
        u32,
        u32,
        *mut *mut c_void,
        *mut *mut c_void,
    ) -> i32;

    #[repr(C)]
    struct BlobVtbl {
        _query_interface: *const c_void,
        _add_ref: *const c_void,
        release: unsafe extern "system" fn(*mut c_void) -> u32,
        get_buffer_pointer: unsafe extern "system" fn(*mut c_void) -> *const u8,
        get_buffer_size: unsafe extern "system" fn(*mut c_void) -> usize,
    }

    unsafe fn blob_bytes(blob: *mut c_void) -> Vec<u8> {
        let vtbl = unsafe { &**(blob as *const *const BlobVtbl) };
        let ptr = unsafe { (vtbl.get_buffer_pointer)(blob) };
        let len = unsafe { (vtbl.get_buffer_size)(blob) };
        unsafe { std::slice::from_raw_parts(ptr, len) }.to_vec()
    }

    unsafe fn release_blob(blob: *mut c_void) {
        if !blob.is_null() {
            let vtbl = unsafe { &**(blob as *const *const BlobVtbl) };
            unsafe { (vtbl.release)(blob) };
        }
    }

    let lib = unsafe { libloading::Library::new("d3dcompiler_47.dll") }
        .map_err(|e| format!("Could not load d3dcompiler_47.dll: {e}"))?;
    let compile: D3DCompileFn = *unsafe { lib.get::<D3DCompileFn>(b"D3DCompile\0") }
        .map_err(|e| format!("Could not resolve D3DCompile: {e}"))?;
    let entry_c = CString::new(entry)?;
    let profile_c = CString::new(profile)?;
    let mut code: *mut c_void = std::ptr::null_mut();
    let mut error: *mut c_void = std::ptr::null_mut();
    const D3DCOMPILE_ENABLE_STRICTNESS: u32 = 1 << 11;
    let hr = unsafe {
        compile(
            hlsl.as_ptr().cast(),
            hlsl.len(),
            std::ptr::null(),
            std::ptr::null(),
            std::ptr::null_mut(),
            entry_c.as_ptr().cast(),
            profile_c.as_ptr().cast(),
            D3DCOMPILE_ENABLE_STRICTNESS,
            0,
            &mut code,
            &mut error,
        )
    };
    if hr < 0 {
        let msg = if !error.is_null() {
            let bytes = unsafe { blob_bytes(error) };
            unsafe { release_blob(error) };
            String::from_utf8_lossy(&bytes).into_owned()
        } else {
            format!("HRESULT {hr:#x}")
        };
        unsafe { release_blob(code) };
        return Err(format!("FXC D3DCompile failed: {msg}").into());
    }
    unsafe { release_blob(error) };
    let bytes = unsafe { blob_bytes(code) };
    unsafe { release_blob(code) };
    Ok(bytes)
}

#[cfg(all(target_os = "windows", not(feature = "vulkan")))]
fn compile_with_dxc_dll(hlsl: &str, entry: &str, profile: &str) -> Result<Vec<u8>> {
    use windows::Win32::Graphics::Direct3D::Dxc::{
        CLSID_DxcCompiler, DxcBuffer, IDxcBlob, IDxcBlobUtf8, IDxcCompiler3, IDxcResult,
        DXC_CP_UTF8, DXC_OUT_ERRORS, DXC_OUT_OBJECT,
    };
    use windows::core::{HSTRING, Interface, PCWSTR};

    type DxcCreateInstanceFn = unsafe extern "system" fn(
        *const windows::core::GUID,
        *const windows::core::GUID,
        *mut *mut std::ffi::c_void,
    ) -> windows::core::HRESULT;

    let lib = unsafe { libloading::Library::new("dxcompiler.dll") }
        .map_err(|e| format!("dxcompiler.dll unavailable: {e}"))?;
    let create: DxcCreateInstanceFn =
        *unsafe { lib.get::<DxcCreateInstanceFn>(b"DxcCreateInstance\0") }?;
    let mut compiler_ptr: *mut std::ffi::c_void = std::ptr::null_mut();
    unsafe { create(&CLSID_DxcCompiler, &IDxcCompiler3::IID, &mut compiler_ptr) }.ok()?;
    let compiler = unsafe { IDxcCompiler3::from_raw(compiler_ptr) };

    let source = DxcBuffer {
        Ptr: hlsl.as_ptr().cast(),
        Size: hlsl.len(),
        Encoding: DXC_CP_UTF8.0,
    };
    let entry_w = HSTRING::from(entry);
    let profile_w = HSTRING::from(profile);
    let args = [
        PCWSTR::from_raw(HSTRING::from("-E").as_ptr()),
        PCWSTR::from_raw(entry_w.as_ptr()),
        PCWSTR::from_raw(HSTRING::from("-T").as_ptr()),
        PCWSTR::from_raw(profile_w.as_ptr()),
        PCWSTR::from_raw(HSTRING::from("-HV").as_ptr()),
        PCWSTR::from_raw(HSTRING::from("2018").as_ptr()),
        PCWSTR::from_raw(HSTRING::from("-O3").as_ptr()),
    ];
    let result: IDxcResult = unsafe { compiler.Compile(&source, Some(&args), None) }?;
    let status = unsafe { result.GetStatus()? };
    if status.is_err() {
        let mut err_blob: Option<IDxcBlobUtf8> = None;
        if unsafe { result.GetOutput(DXC_OUT_ERRORS, std::ptr::null_mut(), &mut err_blob) }.is_ok()
            && let Some(err_blob) = err_blob
        {
            let msg = unsafe {
                std::slice::from_raw_parts(
                    err_blob.GetBufferPointer().cast::<u8>(),
                    err_blob.GetBufferSize(),
                )
            };
            return Err(format!("DXC compile failed: {}", String::from_utf8_lossy(msg)).into());
        }
        return Err(format!("DXC compile failed ({status:?})").into());
    }
    let mut obj: Option<IDxcBlob> = None;
    unsafe { result.GetOutput(DXC_OUT_OBJECT, std::ptr::null_mut(), &mut obj)? };
    let obj = obj.ok_or("Missing DXC object output blob.")?;
    let bytes = unsafe {
        std::slice::from_raw_parts(obj.GetBufferPointer().cast::<u8>(), obj.GetBufferSize())
    }
    .to_vec();
    Ok(bytes)
}

/// Pure-Rust FIPS 180-4 SHA-256 so cache keys need zero extra dependencies.
struct Sha256 {
    state: [u32; 8],
    len: u64,
    buf: [u8; 64],
    buf_len: usize,
}

impl Sha256 {
    fn new() -> Self {
        Self {
            state: [
                0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
                0x5be0cd19,
            ],
            len: 0,
            buf: [0; 64],
            buf_len: 0,
        }
    }

    fn update(&mut self, mut data: &[u8]) {
        self.len += data.len() as u64;
        if self.buf_len > 0 {
            let take = (64 - self.buf_len).min(data.len());
            self.buf[self.buf_len..self.buf_len + take].copy_from_slice(&data[..take]);
            self.buf_len += take;
            data = &data[take..];
            if self.buf_len == 64 {
                let block = self.buf;
                self.compress(&block);
                self.buf_len = 0;
            }
        }
        while data.len() >= 64 {
            let (block, rest) = data.split_at(64);
            self.compress(block.try_into().unwrap());
            data = rest;
        }
        if !data.is_empty() {
            self.buf[..data.len()].copy_from_slice(data);
            self.buf_len = data.len();
        }
    }

    fn finalize_hex(mut self) -> String {
        let total_bits = self.len * 8;
        self.buf[self.buf_len] = 0x80;
        self.buf_len += 1;
        if self.buf_len > 56 {
            self.buf[self.buf_len..].fill(0);
            let block = self.buf;
            self.compress(&block);
            self.buf_len = 0;
        }
        self.buf[self.buf_len..56].fill(0);
        self.buf[56..64].copy_from_slice(&total_bits.to_be_bytes());
        let block = self.buf;
        self.compress(&block);
        let mut out = String::with_capacity(64);
        for word in self.state {
            use std::fmt::Write as _;
            let _ = write!(out, "{word:08x}");
        }
        out
    }

    fn compress(&mut self, block: &[u8; 64]) {
        const K: [u32; 64] = [
            0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
            0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
            0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
            0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
            0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
            0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
            0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
            0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
            0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
            0xc67178f2,
        ];
        let mut w = [0u32; 64];
        for (i, chunk) in block.chunks_exact(4).enumerate() {
            w[i] = u32::from_be_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = self.state;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let t1 = h
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let t2 = s0.wrapping_add(maj);
            h = g;
            g = f;
            f = e;
            e = d.wrapping_add(t1);
            d = c;
            c = b;
            b = a;
            a = t1.wrapping_add(t2);
        }
        for (slot, delta) in self.state.iter_mut().zip([a, b, c, d, e, f, g, h]) {
            *slot = slot.wrapping_add(delta);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sha256_matches_standard_vector() {
        let mut h = Sha256::new();
        h.update(b"abc");
        assert_eq!(
            h.finalize_hex(),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn cache_record_roundtrip_and_corruption_rejection() {
        let record = CachedShader {
            format: BinaryFormat::SpirV,
            vertex_entry: "vs".into(),
            fragment_entry: "fs".into(),
            compute_entry: "cs".into(),
            workgroup_size: [8, 8, 1],
            metadata: vec![1, 2, 3, 4],
            primary: vec![10, 20, 30, 40],
            secondary: vec![50, 60],
            compute: vec![70],
        };
        let encoded = encode_cache_record(&record);
        assert_eq!(decode_cache_record(&encoded), Some(record));
        assert_eq!(decode_cache_record(&encoded[..encoded.len() - 1]), None);
        let mut bad_magic = encoded.clone();
        bad_magic[0] = b'X';
        assert_eq!(decode_cache_record(&bad_magic), None);
    }

    #[test]
    fn shader_pack_roundtrip() {
        let mut pack = Vec::new();
        pack.extend_from_slice(PACK_MAGIC);
        pack.extend_from_slice(&1u32.to_le_bytes());
        pack.extend_from_slice(&1u32.to_le_bytes());
        pack.extend_from_slice(&42u32.to_le_bytes());
        pack.push(PackEntryKind::Wgsl as u8);
        push_str(&mut pack, "vs");
        push_str(&mut pack, "fs");
        push_bytes(&mut pack, &[]);
        push_bytes(&mut pack, &[]);
        push_bytes(&mut pack, b"@fragment fn fs() {}");
        let parsed = parse_shader_pack(&pack).unwrap();
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].id, 42);
        assert_eq!(parsed[0].stage, PackShaderStage::Paint);
        assert_eq!(parsed[0].kind, PackEntryKind::Wgsl);
        assert_eq!(parsed[0].wgsl, "@fragment fn fs() {}");

        pack[4..8].copy_from_slice(&2u32.to_le_bytes());
        pack.insert(16, 0);
        for stage in [PackShaderStage::Paint, PackShaderStage::Backdrop] {
            pack[16] = stage as u8;
            let entry = &parse_shader_pack(&pack).unwrap()[0];
            assert_eq!(entry.stage, stage);
            assert_eq!(entry.wgsl, parsed[0].wgsl);
            for n in 0..pack.len() {
                assert!(parse_shader_pack(&pack[..n]).is_err());
            }
        }
        pack[16] = 3;
        assert!(parse_shader_pack(&pack).is_err());
    }
}
