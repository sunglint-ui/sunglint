// Platform adapters supply a typed device and the window's drawable. All
// allocations, pass ordering, uploads and draw commands live in the renderer.
use std::{cell::Cell, ops::Deref, rc::Rc};

use wgpu_hal::{self as hal, Adapter as _, Instance as _};
use wgpu_types as wgt;

use crate::node_api::Result;

#[cfg(any(feature = "vulkan", target_os = "linux"))]
type Api = hal::api::Vulkan;
#[cfg(all(target_os = "macos", not(feature = "vulkan")))]
type Api = hal::api::Metal;
#[cfg(all(target_os = "windows", not(feature = "vulkan")))]
type Api = hal::api::Dx12;

pub(crate) type RawDevice = <Api as hal::Api>::Device;
pub(crate) type Queue = <Api as hal::Api>::Queue;
pub(crate) type Encoder = <Api as hal::Api>::CommandEncoder;
pub(crate) type Command = <Api as hal::Api>::CommandBuffer;
pub(crate) type Fence = <Api as hal::Api>::Fence;
pub(crate) type SurfaceTexture = <Api as hal::Api>::SurfaceTexture;
pub(crate) type Buffer = <Api as hal::Api>::Buffer;
pub(crate) type Texture = <Api as hal::Api>::Texture;
pub(crate) type View = <Api as hal::Api>::TextureView;
pub(crate) type Sampler = <Api as hal::Api>::Sampler;
pub(crate) type BindGroup = <Api as hal::Api>::BindGroup;
pub(crate) type BindLayout = <Api as hal::Api>::BindGroupLayout;
pub(crate) type PipeLayout = <Api as hal::Api>::PipelineLayout;
pub(crate) type Shader = <Api as hal::Api>::ShaderModule;
pub(crate) type RenderPipeline = <Api as hal::Api>::RenderPipeline;
pub(crate) type ComputePipeline = <Api as hal::Api>::ComputePipeline;
pub(crate) type PipelineCache = <Api as hal::Api>::PipelineCache;

pub(crate) const RGBA: wgt::TextureFormat = wgt::TextureFormat::Rgba8Unorm;
pub(crate) const BGRA: wgt::TextureFormat = wgt::TextureFormat::Bgra8Unorm;

pub(crate) const STORAGE_TEXTURE_FORMATS: [wgt::TextureFormat; 4] = [
    RGBA,
    wgt::TextureFormat::Rgba16Float,
    wgt::TextureFormat::R32Float,
    wgt::TextureFormat::R32Uint,
];

#[derive(Clone, Copy, Default)]
pub(crate) struct MemoryStats {
    pub buffer_bytes: u64,
    pub texture_bytes: u64,
    pub buffer_count: u64,
    pub texture_count: u64,
}

pub(crate) struct Device {
    raw: RawDevice,
    // Keep the HAL adapter and instance alive until after the device and surfaces drop (required by Vulkan).
    #[cfg(not(all(target_os = "macos", not(feature = "vulkan"))))]
    pub(super) adapter: <Api as hal::Api>::Adapter,
    #[allow(dead_code)]
    pub(super) instance: <Api as hal::Api>::Instance,
    pub memory: Cell<MemoryStats>,
}

impl Deref for Device {
    type Target = RawDevice;

    fn deref(&self) -> &Self::Target {
        &self.raw
    }
}

pub(crate) struct Graphics {
    pub device: Rc<Device>,
    pub queue: Queue,
    pub info: wgt::AdapterInfo,
    pub limits: wgt::Limits,
    pub row_alignment: u32,
    pub copy_alignment: u64,
    pub samples: u32,
    pub workgroup_limit: u32,
    pub storage_formats: [bool; STORAGE_TEXTURE_FORMATS.len()],
}

impl Graphics {
    pub fn open(window: &mut Option<Window>) -> Result<Self> {
        let backend_options = wgt::BackendOptions {
            #[cfg(all(target_os = "windows", not(feature = "vulkan")))]
            dx12: wgt::Dx12BackendOptions {
                presentation_system: if window.as_ref().is_some_and(Window::uses_composition) {
                    wgt::Dx12SwapchainKind::DxgiFromVisual
                } else {
                    wgt::Dx12SwapchainKind::DxgiFromHwnd
                },
                ..Default::default()
            },
            ..Default::default()
        };
        let instance = unsafe {
            <Api as hal::Api>::Instance::init(&hal::InstanceDescriptor {
                name: "sunglint HAL",
                flags: crate::debug::instance_flags(),
                memory_budget_thresholds: Default::default(),
                backend_options,
                telemetry: None,
                display: None,
            })?
        };
        #[cfg(not(all(target_os = "macos", not(feature = "vulkan"))))]
        if let Some(window) = window {
            window.create_surface(&instance)?;
        }
        #[cfg(not(all(target_os = "macos", not(feature = "vulkan"))))]
        let surface = window.as_ref().and_then(|window| window.surface.as_deref());
        #[cfg(all(target_os = "macos", not(feature = "vulkan")))]
        let surface = None;

        let adapters = unsafe { instance.enumerate_adapters(surface) };
        let selected = adapters
            .iter()
            .position(|candidate| {
                #[cfg(all(target_os = "macos", not(feature = "vulkan")))]
                if let Some(window) = window.as_ref() {
                    return window.layer.device().is_some_and(|device| {
                        std::ptr::eq(candidate.adapter.raw_device(), &*device)
                    });
                }
                candidate.info.device_type != wgt::DeviceType::Cpu
            })
            .or_else(|| (!adapters.is_empty()).then_some(0))
            .ok_or("No suitable GPU adapter.")?;
        let adapter = adapters.into_iter().nth(selected).unwrap();

        #[cfg(not(all(target_os = "macos", not(feature = "vulkan"))))]
        if let Some(window) = window {
            window.set_configuration(&adapter.adapter)?;
        }
        let caps = &adapter.capabilities;
        let limits = wgt::Limits::default()
            .using_resolution(caps.limits.clone())
            .using_alignment(caps.limits.clone());
        let color = unsafe { adapter.adapter.texture_format_capabilities(RGBA) };
        let samples = if color.contains(hal::TextureFormatCapabilities::MULTISAMPLE_X4)
            && color.contains(hal::TextureFormatCapabilities::MULTISAMPLE_RESOLVE)
        {
            4
        } else {
            1
        };
        let features = wgt::Features::empty();
        let storage_formats = STORAGE_TEXTURE_FORMATS.map(|format| unsafe {
            adapter
                .adapter
                .texture_format_capabilities(format)
                .contains(
                    hal::TextureFormatCapabilities::STORAGE_WRITE_ONLY
                        | hal::TextureFormatCapabilities::COLOR_ATTACHMENT
                        | hal::TextureFormatCapabilities::SAMPLED
                        | hal::TextureFormatCapabilities::COPY_SRC,
                )
        });
        let hal::OpenDevice { device, queue } = unsafe {
            adapter
                .adapter
                .open(features, &limits, &Default::default())?
        };
        Ok(Self {
            device: Rc::new(Device {
                raw: device,
                #[cfg(not(all(target_os = "macos", not(feature = "vulkan"))))]
                adapter: adapter.adapter,
                instance,
                memory: Cell::default(),
            }),
            queue,
            info: adapter.info,
            limits,
            row_alignment: caps.alignments.buffer_copy_pitch.get() as u32,
            copy_alignment: caps.alignments.buffer_copy_offset.get(),
            samples,
            workgroup_limit: caps.limits.max_compute_workgroups_per_dimension,
            storage_formats,
        })
    }
}

#[cfg(all(target_os = "macos", not(feature = "vulkan")))]
pub(crate) use crate::appkit_surface::WindowSurface as Window;

#[cfg(all(target_os = "macos", not(feature = "vulkan")))]
mod metal {
    use super::*;
    use objc2::{rc::Retained, runtime::ProtocolObject};
    use objc2_metal::{MTLCommandBuffer, MTLCommandBufferStatus, MTLTexture};
    use objc2_quartz_core::CAMetalDrawable;

    pub(crate) struct Drawable {
        drawable: Retained<ProtocolObject<dyn CAMetalDrawable>>,
        texture: Texture,
        pub size: [u32; 2],
    }

    impl Window {
        pub fn attach_to_device(&mut self, _: &Device, _: bool) -> Result<()> {
            Ok(())
        }

        pub fn needs_configuration(&self, _: [u32; 2]) -> bool {
            false
        }

        pub fn acquire(
            &mut self,
            _: &Device,
            _: &Fence,
            requested: [u32; 2],
        ) -> Result<Option<Drawable>> {
            let Some(size) = self.drawable_extent(requested[0], requested[1]) else {
                return Ok(None);
            };
            let Some(drawable) = self.layer.nextDrawable() else {
                return Ok(None);
            };
            let raw = drawable.texture();
            if [raw.width(), raw.height()] != size.map(|value| value as usize) {
                return Ok(None);
            }
            let raw_type = raw.textureType();
            let texture = unsafe {
                RawDevice::texture_from_raw(
                    raw,
                    BGRA,
                    raw_type,
                    1,
                    1,
                    super::super::resources::extent(size).into(),
                    None,
                )
            };
            Ok(Some(Drawable {
                drawable,
                texture,
                size,
            }))
        }

        pub fn ready_to_present(&self, requested: [u32; 2], actual: [u32; 2]) -> bool {
            self.drawable_extent(requested[0], requested[1]) == Some(actual)
        }
    }

    impl Drawable {
        pub fn texture(&self) -> &Texture {
            &self.texture
        }
        pub fn surface_texture(&self) -> Option<&SurfaceTexture> {
            None
        }
        pub fn schedule_present(&self, encoder: &Encoder) {
            encoder
                .raw_command_buffer()
                .unwrap()
                .presentDrawable(ProtocolObject::from_ref(&*self.drawable));
        }
        pub fn register_presented_handler(
            &self,
            presented: &std::sync::Arc<std::sync::Mutex<std::collections::VecDeque<f64>>>,
        ) {
            use block2::RcBlock;
            use objc2_metal::MTLDrawable;
            use std::ptr::NonNull;
            let log = presented.clone();
            let block = RcBlock::new(move |drawable: NonNull<ProtocolObject<dyn MTLDrawable>>| {
                let time: f64 = unsafe { objc2::msg_send![drawable.as_ref(), presentedTime] };
                if time > 0.0
                    && let Ok(mut times) = log.lock()
                {
                    if times.len() >= 4096 {
                        times.pop_front();
                    }
                    times.push_back(time * 1000.0);
                }
            });
            unsafe {
                self.drawable.addPresentedHandler(RcBlock::as_ptr(&block));
            }
        }
        pub fn present(&mut self, _: &Queue) -> Result<bool> {
            Ok(true)
        }
        pub fn discard(&mut self) {}
    }

    pub(crate) struct Timestamp(Retained<ProtocolObject<dyn MTLCommandBuffer>>);
    impl Timestamp {
        pub fn new(encoder: &Encoder) -> Option<Self> {
            encoder
                .raw_command_buffer()
                .map(|buffer| Self(buffer.into()))
        }
        pub fn interval(&self) -> Option<(f64, f64)> {
            if self.0.status() != MTLCommandBufferStatus::Completed {
                return None;
            }
            Some(unsafe {
                (
                    objc2::msg_send![&*self.0, GPUStartTime],
                    objc2::msg_send![&*self.0, GPUEndTime],
                )
            })
        }
    }
}

#[cfg(all(target_os = "macos", not(feature = "vulkan")))]
pub(crate) use metal::{Drawable, Timestamp};

#[cfg(not(all(target_os = "macos", not(feature = "vulkan"))))]
mod surface_window {
    use super::*;
    use hal::{Queue as _, Surface as _};
    use raw_window_handle::{RawDisplayHandle, RawWindowHandle};
    use std::time::Duration;

    type Surface = <Api as hal::Api>::Surface;

    pub(crate) struct Window {
        // Dropped before the platform window it was created from.
        pub(super) surface: Option<Rc<Surface>>,
        platform: PlatformWindow,
        alpha_mode: wgt::CompositeAlphaMode,
        #[cfg(all(target_os = "windows", not(feature = "vulkan")))]
        composition: bool,
        config: Option<hal::SurfaceConfiguration>,
        size: Option<[u32; 2]>,
        outdated: Rc<Cell<bool>>,
    }

    pub(crate) struct Drawable {
        surface: Rc<Surface>,
        texture: Option<SurfaceTexture>,
        outdated: Rc<Cell<bool>>,
        pub size: [u32; 2],
        #[cfg(target_os = "linux")]
        commit: Option<native_window::Commit>,
    }

    impl Window {
        pub fn from_js(env: napi_sys::napi_env, value: napi_sys::napi_value) -> Result<Self> {
            Ok(Self {
                platform: PlatformWindow::from_js(env, value)?,
                surface: None,
                alpha_mode: wgt::CompositeAlphaMode::Opaque,
                #[cfg(all(target_os = "windows", not(feature = "vulkan")))]
                composition: false,
                config: None,
                size: None,
                outdated: Rc::new(Cell::new(false)),
            })
        }

        #[cfg(all(target_os = "windows", not(feature = "vulkan")))]
        pub fn with_composition(mut self) -> Self {
            self.composition = true;
            self.alpha_mode = wgt::CompositeAlphaMode::PreMultiplied;
            self
        }

        /// Enable DirectComposition (`DxgiFromVisual`) while keeping the main content window opaque,
        /// so an attached overlay HWND can present with premultiplied alpha on the same device.
        #[cfg(all(target_os = "windows", not(feature = "vulkan")))]
        pub fn with_composition_overlay(mut self) -> Self {
            self.composition = true;
            self
        }

        #[cfg(all(target_os = "windows", not(feature = "vulkan")))]
        pub(super) fn uses_composition(&self) -> bool {
            self.composition
        }

        pub fn attach_to_device(
            &mut self,
            device: &Device,
            prefer_transparent: bool,
        ) -> Result<()> {
            self.create_surface(&device.instance)?;
            if prefer_transparent {
                let caps = unsafe {
                    device
                        .adapter
                        .surface_capabilities(self.surface.as_ref().unwrap())
                }
                .ok_or("GPU adapter cannot present to the overlay window.")?;
                if caps
                    .composite_alpha_modes
                    .contains(&wgt::CompositeAlphaMode::PreMultiplied)
                {
                    self.alpha_mode = wgt::CompositeAlphaMode::PreMultiplied;
                } else if caps
                    .composite_alpha_modes
                    .contains(&wgt::CompositeAlphaMode::PostMultiplied)
                {
                    self.alpha_mode = wgt::CompositeAlphaMode::PostMultiplied;
                } else if caps
                    .composite_alpha_modes
                    .contains(&wgt::CompositeAlphaMode::Inherit)
                {
                    self.alpha_mode = wgt::CompositeAlphaMode::Inherit;
                }
            }
            self.set_configuration(&device.adapter)
        }

        pub(super) fn create_surface(
            &mut self,
            instance: &<Api as hal::Api>::Instance,
        ) -> Result<()> {
            let (display, window) = self.platform.raw_handles()?;
            let surface = unsafe { instance.create_surface(display, window)? };
            self.surface = Some(Rc::new(surface));
            Ok(())
        }

        pub(super) fn set_configuration(
            &mut self,
            adapter: &<Api as hal::Api>::Adapter,
        ) -> Result<()> {
            let caps = unsafe { adapter.surface_capabilities(self.surface.as_ref().unwrap()) }
                .ok_or("GPU adapter cannot present to the window.")?;
            if !caps.texture_formats().any(|format| format == BGRA)
                || !caps.present_modes.contains(&wgt::PresentMode::Fifo)
                || !caps.composite_alpha_modes.contains(&self.alpha_mode)
            {
                return Err(format!(
                    "The window requires BGRA8 and {:?} FIFO presentation.",
                    self.alpha_mode,
                ).into());
            }
            #[cfg(target_os = "linux")]
            let present_mode = self.platform.present_mode(&caps.present_modes);
            #[cfg(not(target_os = "linux"))]
            let present_mode = wgt::PresentMode::Fifo;
            self.config = Some(hal::SurfaceConfiguration {
                maximum_frame_latency: 2u32.clamp(
                    *caps.maximum_frame_latency.start(),
                    *caps.maximum_frame_latency.end(),
                ),
                present_mode,
                composite_alpha_mode: self.alpha_mode,
                format: BGRA,
                color_space: wgt::SurfaceColorSpace::Srgb,
                extent: super::super::resources::extent([1, 1]),
                usage: wgt::TextureUses::COLOR_TARGET,
                view_formats: Vec::new(),
            });
            Ok(())
        }

        fn configure(&mut self, device: &Device, size: [u32; 2]) -> Result<()> {
            let config = self.config.as_mut().unwrap();
            config.extent = super::super::resources::extent(size);
            unsafe { self.surface.as_ref().unwrap().configure(device, config)? };
            self.size = Some(size);
            self.outdated.set(false);
            Ok(())
        }

        #[cfg(all(target_os = "windows", not(feature = "vulkan")))]
        pub fn prepare_composition(&mut self, device: &Device) -> Result<()> {
            // Configure now so a compositor failure can fall back before the scene chooses its clear color.
            let _guard = self.platform.enter_acquire()?;
            let size = self.platform.client_extent().unwrap_or([1, 1]);
            self.configure(device, size)
        }

        pub fn needs_configuration(&self, size: [u32; 2]) -> bool {
            // The client extent can change between this check and acquisition.
            // Wait before any possible swapchain reconfiguration.
            self.outdated.get() || self.size != Some(size)
        }

        pub fn acquire(
            &mut self,
            device: &Device,
            fence: &Fence,
            size: [u32; 2],
        ) -> Result<Option<Drawable>> {
            if self.platform.visible_client_extent(size) != Some(size) {
                return Ok(None);
            }
            // Before acquiring: Vulkan cannot give an acquired image back.
            #[cfg(target_os = "linux")]
            let Some(commit) = self.platform.begin_commit(size) else {
                return Ok(None);
            };
            #[allow(clippy::let_unit_value)]
            let _guard = self.platform.enter_acquire()?;
            if self.needs_configuration(size) {
                self.configure(device, size)?;
            }
            let surface = self.surface.as_ref().unwrap();
            match unsafe { surface.acquire_texture(Some(Duration::from_millis(16)), fence) } {
                Ok(frame) => {
                    self.outdated.set(frame.suboptimal);
                    Ok(Some(Drawable {
                        surface: surface.clone(),
                        texture: Some(frame.texture),
                        outdated: self.outdated.clone(),
                        size,
                        #[cfg(target_os = "linux")]
                        commit: Some(commit),
                    }))
                }
                Err(hal::SurfaceError::Timeout) => Ok(None),
                Err(hal::SurfaceError::Outdated) => {
                    self.outdated.set(true);
                    Ok(None)
                }
                Err(error) => {
                    self.outdated.set(true);
                    Err(error.into())
                }
            }
        }

        pub fn ready_to_present(&self, requested: [u32; 2], actual: [u32; 2]) -> bool {
            self.platform.ready_to_present(requested, actual)
        }

        pub fn dispose(&mut self, device: &Device) {
            if let Some(surface) = &self.surface
                && self.size.take().is_some()
            {
                self.outdated.set(false);
                unsafe { surface.unconfigure(device) };
            }
        }
    }

    impl Drawable {
        pub fn texture(&self) -> &Texture {
            std::borrow::Borrow::borrow(self.texture.as_ref().unwrap())
        }
        pub fn surface_texture(&self) -> Option<&SurfaceTexture> {
            self.texture.as_ref()
        }
        pub fn schedule_present(&self, _: &Encoder) {}
        pub fn register_presented_handler(
            &self,
            _: &std::sync::Arc<std::sync::Mutex<std::collections::VecDeque<f64>>>,
        ) {
        }
        pub fn present(&mut self, queue: &Queue) -> Result<bool> {
            let presented = unsafe { queue.present(&self.surface, self.texture.take().unwrap()) };
            #[cfg(target_os = "linux")]
            if let Some(commit) = self.commit.take() {
                commit.finish(presented.is_ok());
            }
            match presented {
                Ok(()) => Ok(true),
                Err(hal::SurfaceError::Outdated) => {
                    self.outdated.set(true);
                    Ok(false)
                }
                Err(hal::SurfaceError::Timeout) => Ok(false),
                Err(error) => {
                    self.outdated.set(true);
                    Err(error.into())
                }
            }
        }
        pub fn discard(&mut self) {
            if let Some(texture) = self.texture.take() {
                unsafe { self.surface.discard_texture(texture) };
            }
        }
    }

    impl Drop for Drawable {
        fn drop(&mut self) {
            self.discard();
        }
    }

    pub(crate) struct Timestamp;
    impl Timestamp {
        pub fn new(_: &Encoder) -> Option<Self> {
            None
        }
        pub fn interval(&self) -> Option<(f64, f64)> {
            None
        }
    }

    #[cfg(target_os = "windows")]
    mod native_window {
        use super::*;
        use raw_window_handle::{Win32WindowHandle, WindowsDisplayHandle};
        use std::num::NonZeroIsize;
        use windows::Win32::{
            Foundation::{HWND, RECT},
            System::{LibraryLoader::GetModuleHandleW, Threading::GetCurrentProcessId},
            UI::{
                HiDpi::{
                    DPI_AWARENESS_CONTEXT, GetWindowDpiAwarenessContext,
                    SetThreadDpiAwarenessContext,
                },
                WindowsAndMessaging::{
                    GWLP_HINSTANCE, GetClientRect, GetWindowLongPtrW, GetWindowThreadProcessId,
                    IsIconic, IsWindowVisible,
                },
            },
        };

        pub(super) struct AcquireGuard(DPI_AWARENESS_CONTEXT);
        impl Drop for AcquireGuard {
            fn drop(&mut self) {
                unsafe { SetThreadDpiAwarenessContext(self.0) };
            }
        }

        pub(super) struct PlatformWindow {
            hwnd: HWND,
            dpi: DPI_AWARENESS_CONTEXT,
        }

        impl PlatformWindow {
            pub fn from_js(env: napi_sys::napi_env, value: napi_sys::napi_value) -> Result<Self> {
                let mut raw = 0;
                let mut exact = false;
                crate::node_api::check(
                    unsafe {
                        napi_sys::napi_get_value_bigint_uint64(env, value, &mut raw, &mut exact)
                    },
                    "read HWND",
                )?;
                if !exact || raw == 0 {
                    return Err("Expected a nonzero HWND.".into());
                }
                let hwnd = HWND(std::ptr::without_provenance_mut(usize::try_from(raw)?));
                let mut owner = 0;
                if unsafe {
                    GetWindowThreadProcessId(hwnd, Some(&mut owner)) == 0
                        || owner != GetCurrentProcessId()
                } {
                    return Err("Expected a live HWND owned by this process.".into());
                }
                let dpi = unsafe { GetWindowDpiAwarenessContext(hwnd) };
                if dpi.0.is_null() {
                    return Err("Window DPI awareness is unavailable.".into());
                }
                Ok(Self { hwnd, dpi })
            }

            pub fn raw_handles(&self) -> Result<(RawDisplayHandle, RawWindowHandle)> {
                let mut handle =
                    Win32WindowHandle::new(NonZeroIsize::new(self.hwnd.0 as isize).unwrap());
                // Vulkan requires Win32WindowHandle::hinstance to be populated.
                let instance = unsafe { GetWindowLongPtrW(self.hwnd, GWLP_HINSTANCE) };
                let hinstance = NonZeroIsize::new(instance).or_else(|| {
                    unsafe { GetModuleHandleW(None).ok() }
                        .and_then(|module| NonZeroIsize::new(module.0 as isize))
                });
                handle.hinstance = hinstance;
                Ok((
                    RawDisplayHandle::Windows(WindowsDisplayHandle::new()),
                    RawWindowHandle::Win32(handle),
                ))
            }

            fn dpi_guard(&self) -> Option<AcquireGuard> {
                let previous = unsafe { SetThreadDpiAwarenessContext(self.dpi) };
                (!previous.0.is_null()).then_some(AcquireGuard(previous))
            }

            pub fn enter_acquire(&self) -> Result<AcquireGuard> {
                self.dpi_guard()
                    .ok_or_else(|| "Could not enter the window DPI context.".into())
            }

            pub fn visible_client_extent(&self, _: [u32; 2]) -> Option<[u32; 2]> {
                let _dpi = self.dpi_guard()?;
                if unsafe { !IsWindowVisible(self.hwnd).as_bool() || IsIconic(self.hwnd).as_bool() } {
                    return None;
                }
                self.client_extent()
            }

            pub fn client_extent(&self) -> Option<[u32; 2]> {
                let mut rect = RECT::default();
                unsafe { GetClientRect(self.hwnd, &mut rect).ok()? };
                let [w, h] = [rect.right - rect.left, rect.bottom - rect.top];
                (w > 0 && h > 0).then_some([w as u32, h as u32])
            }

            pub fn ready_to_present(&self, requested: [u32; 2], _: [u32; 2]) -> bool {
                self.visible_client_extent(requested).is_some()
            }
        }
    }

    #[cfg(target_os = "macos")]
    mod native_window {
        use super::*;
        use raw_window_handle::{AppKitDisplayHandle, AppKitWindowHandle};
        use std::{ffi::c_void, ptr::NonNull};

        pub(super) struct PlatformWindow {
            surface: crate::appkit_surface::WindowSurface,
        }

        impl PlatformWindow {
            pub fn from_js(env: napi_sys::napi_env, value: napi_sys::napi_value) -> Result<Self> {
                Ok(Self {
                    surface: crate::appkit_surface::WindowSurface::from_js(env, value)?,
                })
            }

            pub fn raw_handles(&self) -> Result<(RawDisplayHandle, RawWindowHandle)> {
                let view: *mut c_void = unsafe { objc2::msg_send![&*self.surface.layer, delegate] };
                let ns_view = NonNull::new(view)
                    .ok_or("AppKit CAMetalLayer has no owning NSView delegate.")?;
                Ok((
                    RawDisplayHandle::AppKit(AppKitDisplayHandle::new()),
                    RawWindowHandle::AppKit(AppKitWindowHandle::new(ns_view)),
                ))
            }

            pub fn enter_acquire(&self) -> Result<()> {
                Ok(())
            }

            pub fn visible_client_extent(&self, requested: [u32; 2]) -> Option<[u32; 2]> {
                self.surface.drawable_extent(requested[0], requested[1])
            }

            pub fn ready_to_present(&self, requested: [u32; 2], actual: [u32; 2]) -> bool {
                self.surface.drawable_extent(requested[0], requested[1]) == Some(actual)
            }
        }
    }

    #[cfg(target_os = "linux")]
    mod native_window {
        use super::*;
        use raw_window_handle::{
            WaylandDisplayHandle, WaylandWindowHandle, XcbDisplayHandle, XcbWindowHandle,
            XlibDisplayHandle, XlibWindowHandle,
        };
        use crate::wayland_surface::{WAYLAND_SURFACE_TAG, WaylandSurface};
        use std::{
            ffi::{CStr, c_void},
            num::NonZeroU32,
            ptr::NonNull,
        };

        pub(super) struct PlatformWindow {
            display: RawDisplayHandle,
            window: RawWindowHandle,
            /// Set for a window of linux.node, which shares the surface with the renderer.
            shared: Option<SharedSurface>,
        }

        /// Dropped with the window, after its Vulkan surface.
        struct SharedSurface(WaylandSurface);

        impl SharedSurface {
            fn from_js(env: napi_sys::napi_env, value: napi_sys::napi_value) -> Result<Option<Self>> {
                let mut tagged = false;
                crate::node_api::check(
                    unsafe {
                        napi_sys::napi_check_object_type_tag(env, value, &WAYLAND_SURFACE_TAG, &mut tagged)
                    },
                    "check Wayland surface type",
                )?;
                if !tagged {
                    return Ok(None);
                }
                let mut data = std::ptr::null_mut();
                crate::node_api::check(
                    unsafe { napi_sys::napi_unwrap(env, value, &mut data) },
                    "unwrap Wayland surface",
                )?;
                let surface = *unsafe { data.cast::<WaylandSurface>().as_ref() }
                    .ok_or("Wayland surface data is missing.")?;
                if !unsafe { (surface.retain)(surface.id) } {
                    return Err("The window is closing or already has a renderer.".into());
                }
                Ok(Some(Self(surface)))
            }
        }

        impl Drop for SharedSurface {
            fn drop(&mut self) {
                unsafe { (self.0.release)(self.0.id) };
            }
        }

        /// Permission to commit one frame. Dropping it reports that no frame was committed.
        pub(super) struct Commit(Option<WaylandSurface>);

        impl Commit {
            pub fn finish(mut self, presented: bool) {
                if let Some(surface) = self.0.take() {
                    unsafe { (surface.end)(surface.id, presented) };
                }
            }
        }

        impl Drop for Commit {
            fn drop(&mut self) {
                if let Some(surface) = self.0.take() {
                    unsafe { (surface.end)(surface.id, false) };
                }
            }
        }

        fn prop(
            env: napi_sys::napi_env,
            object: napi_sys::napi_value,
            name: &CStr,
        ) -> Result<napi_sys::napi_value> {
            crate::node_api::value("read Linux window property", |out| unsafe {
                napi_sys::napi_get_named_property(env, object, name.as_ptr(), out)
            })
        }

        fn read_u64(env: napi_sys::napi_env, value: napi_sys::napi_value) -> Result<u64> {
            let mut raw = 0;
            let mut exact = false;
            crate::node_api::check(
                unsafe { napi_sys::napi_get_value_bigint_uint64(env, value, &mut raw, &mut exact) },
                "read Linux native handle",
            )?;
            if !exact || raw == 0 {
                return Err("Expected a nonzero native window handle.".into());
            }
            Ok(raw)
        }

        fn read_ptr(
            env: napi_sys::napi_env,
            value: napi_sys::napi_value,
        ) -> Result<NonNull<c_void>> {
            let raw = usize::try_from(read_u64(env, value)?)?;
            NonNull::new(std::ptr::without_provenance_mut(raw))
                .ok_or_else(|| "Expected a non-null native pointer.".into())
        }

        impl PlatformWindow {
            pub fn from_js(env: napi_sys::napi_env, value: napi_sys::napi_value) -> Result<Self> {
                if let Some(shared) = SharedSurface::from_js(env, value)? {
                    let pointer = |raw| NonNull::new(raw).ok_or("The Wayland surface is missing.");
                    return Ok(Self {
                        display: RawDisplayHandle::Wayland(WaylandDisplayHandle::new(pointer(shared.0.display)?)),
                        window: RawWindowHandle::Wayland(WaylandWindowHandle::new(pointer(shared.0.surface)?)),
                        shared: Some(shared),
                    });
                }
                let kind = crate::bindings::read_utf8(env, prop(env, value, c"kind")?)?;
                let (display, window) = match kind.as_str() {
                    "wayland" => {
                        let display = read_ptr(env, prop(env, value, c"display")?)?;
                        let surface = read_ptr(env, prop(env, value, c"surface")?)?;
                        (
                            RawDisplayHandle::Wayland(WaylandDisplayHandle::new(display)),
                            RawWindowHandle::Wayland(WaylandWindowHandle::new(surface)),
                        )
                    }
                    "xlib" => {
                        let display = read_ptr(env, prop(env, value, c"display")?)?;
                        let window = read_u64(env, prop(env, value, c"window")?)?;
                        (
                            RawDisplayHandle::Xlib(XlibDisplayHandle::new(Some(display), 0)),
                            RawWindowHandle::Xlib(XlibWindowHandle::new(window)),
                        )
                    }
                    "xcb" => {
                        let connection = read_ptr(env, prop(env, value, c"connection")?)?;
                        let mut id = 0u32;
                        crate::node_api::check(
                            unsafe {
                                napi_sys::napi_get_value_uint32(
                                    env,
                                    prop(env, value, c"window")?,
                                    &mut id,
                                )
                            },
                            "read XCB window ID",
                        )?;
                        let window = NonZeroU32::new(id)
                            .ok_or("Expected a nonzero XCB window ID.")?;
                        (
                            RawDisplayHandle::Xcb(XcbDisplayHandle::new(Some(connection), 0)),
                            RawWindowHandle::Xcb(XcbWindowHandle::new(window)),
                        )
                    }
                    _ => return Err("Expected a wayland, xlib, or xcb window handle.".into()),
                };
                Ok(Self { display, window, shared: None })
            }

            /// A window of linux.node commits once per frame callback, so it needs no second queue.
            /// FIFO would add one that stalls while the window is hidden. Mailbox cannot tear either.
            pub fn present_mode(&self, supported: &[wgt::PresentMode]) -> wgt::PresentMode {
                if self.shared.is_some() && supported.contains(&wgt::PresentMode::Mailbox) {
                    wgt::PresentMode::Mailbox
                } else {
                    wgt::PresentMode::Fifo
                }
            }

            pub fn begin_commit(&self, [width, height]: [u32; 2]) -> Option<Commit> {
                let surface = self.shared.as_ref().map(|shared| shared.0);
                let allowed = surface.is_none_or(|surface| unsafe { (surface.begin)(surface.id, width, height) });
                allowed.then_some(Commit(surface))
            }

            pub fn raw_handles(&self) -> Result<(RawDisplayHandle, RawWindowHandle)> {
                Ok((self.display, self.window))
            }

            pub fn enter_acquire(&self) -> Result<()> {
                Ok(())
            }

            pub fn visible_client_extent(&self, requested: [u32; 2]) -> Option<[u32; 2]> {
                (requested[0] > 0 && requested[1] > 0).then_some(requested)
            }

            pub fn ready_to_present(&self, _: [u32; 2], actual: [u32; 2]) -> bool {
                actual[0] > 0 && actual[1] > 0
            }
        }
    }

    use native_window::PlatformWindow;
}

#[cfg(not(all(target_os = "macos", not(feature = "vulkan"))))]
pub(crate) use surface_window::{Drawable, Timestamp, Window};
