use std::{collections::HashMap, iter, num::NonZeroU64, ops::Range, rc::Rc};

use wgpu_hal::{self as hal, CommandEncoder as _};
use wgpu_types as wgt;

use crate::{
    compute::Compute,
    custom::Custom,
    damage::{ChangedPixels, Rect, Regions, RootDamage, filter_scissor, overlay_inputs},
    draw_stream::{BACKDROP, CUSTOM_PASS, CustomPassDraw, PassArea, backdrop_extents},
    frame::{Frame, Submission},
    node_api::Result,
    packet::{OverlayPacket, Packet, intersect},
    platform as gpu,
    programs::{INDEX_COUNT, Programs},
    readback::Readback,
    resources::{
        Buffer, COLOR, Image, ImageSpec, MappedBuffer, Owned, SAMPLE, STORAGE, begin_pass,
        buffer_copy, copy_base, copy_image, scissor, transition_texture, view,
    },
    storage::{StorageBuffers, allocate_id},
    textures::{SampledImage, Textures},
};

/// Beginning a color pass always transfers ownership. Only the load op depends on coverage.
fn prepare_attachment(
    complete: bool,
    transition: impl FnOnce(wgt::TextureUses) -> wgt::TextureUses,
) -> bool {
    let previous = transition(COLOR);
    complete || previous == wgt::TextureUses::UNINITIALIZED
}

struct Target {
    view: Owned<gpu::View>,
    sampled: Option<SampledImage>,
    image: Rc<Image>,
}

impl Target {
    fn new(
        device: &Rc<gpu::Device>,
        programs: &Programs,
        size: [u32; 2],
        format: wgt::TextureFormat,
        usage: wgt::TextureUses,
    ) -> Result<Self> {
        let image = Rc::new(Image::new(
            device,
            ImageSpec {
                size,
                format,
                layers: 1,
                mips: 1,
                samples: 1,
                usage,
            },
        )?);
        let view = image.view(wgt::TextureViewDimension::D2, COLOR, Default::default())?;
        let sampled = if usage.contains(SAMPLE) {
            Some(SampledImage::new(
                device,
                programs,
                image.clone(),
                false,
                false,
            )?)
        } else {
            None
        };
        Ok(Self {
            view,
            sampled,
            image,
        })
    }
}

/// Normalized texture coordinates depend on the allocation shared by all active
/// filters. Resizing it can change rounding even for an otherwise unchanged draw.
#[derive(Clone, Copy, PartialEq)]
struct Projection {
    logical: [f32; 2],
    origin: [f32; 2],
    clear: [f32; 4],
    filter_grid: Option<[[u32; 2]; 2]>,
}

#[derive(Default)]
struct Retained {
    target: Option<Rc<Target>>,
    presented: Option<Projection>,
}

impl Retained {
    fn prepare(
        &mut self,
        device: &Rc<gpu::Device>,
        programs: &Programs,
        format: wgt::TextureFormat,
        size: [u32; 2],
    ) -> Result<Rc<Target>> {
        if self
            .target
            .as_ref()
            .is_none_or(|target| target.image.spec.size != size)
        {
            self.target = Some(Rc::new(Target::new(
                device,
                programs,
                size,
                format,
                COLOR | SAMPLE | wgt::TextureUses::COPY_SRC | wgt::TextureUses::COPY_DST,
            )?));
            self.presented = None;
        }
        Ok(self.target.as_ref().unwrap().clone())
    }

    fn current(&self) -> Option<&Rc<Target>> {
        self.presented.and(self.target.as_ref())
    }
}

struct Backdrop {
    binding: Owned<gpu::BindGroup>,
    original: SampledImage,
    horizontal: Target,
    combined: Option<Target>,
}

struct EncodeInput<'a> {
    logical: [f32; 2],
    pixel_size: [u32; 2],
    origin: [f32; 2],
    clear_color: [f32; 4],
    draws: &'a [[u32; 8]],
    compositions: &'a HashMap<u32, Rc<Target>>,
    backdrop: Option<&'a Rc<Backdrop>>,
    backdrop_content: Option<(&'a Rc<Target>, [f32; 2])>,
}

fn samples_content_backdrop(draws: &[[u32; 8]]) -> bool {
    let mut index = 0;
    while let Some(&[op, count, _, _, _, end, _, _]) = draws.get(index) {
        if count == 0 {
            if op == BACKDROP {
                return true;
            }
            if op == 1 {
                // The validated end marker delimits a capture in its own backdrop root.
                index = end as usize + 1;
                continue;
            }
        }
        index += 1;
    }
    false
}

pub(crate) struct Renderer {
    submission: Submission,
    window: Option<gpu::Window>,
    overlay_window: Option<gpu::Window>,
    device: Rc<gpu::Device>,
    info: wgt::AdapterInfo,
    limits: wgt::Limits,
    row_alignment: u32,
    format: wgt::TextureFormat,
    tables: [Option<Rc<Buffer>>; 5],
    textures: Textures,
    storage: StorageBuffers,
    custom: Custom,
    compute: Compute,
    readbacks: HashMap<u32, Readback>,
    next_readback: u32,
    retained: Retained,
    replay_target: Option<Rc<Target>>,
    compositions: HashMap<u32, Rc<Target>>,
    overlay_retained: Retained,
    overlay_replay_target: Option<Rc<Target>>,
    overlay_compositions: HashMap<u32, Rc<Target>>,
    backdrop: Option<Rc<Backdrop>>,
    // Bind group layouts must outlive the groups allocated from them.
    programs: Programs,
    poisoned: bool,
}

impl Renderer {
    pub(crate) fn new(mut window: Option<gpu::Window>) -> Result<Self> {
        let graphics = gpu::Graphics::open(&mut window)?;
        let format = if window.is_some() {
            gpu::BGRA
        } else {
            gpu::RGBA
        };
        let programs = Programs::new(&graphics.device, &graphics.info, format, graphics.samples)?;
        let textures = Textures::new(&graphics, &programs)?;
        let custom = Custom::new(&graphics);
        let storage = StorageBuffers::new(graphics.limits.max_buffer_size);
        let compute = Compute::new(graphics.storage_formats);
        let submission = Submission::new(
            &graphics.device,
            graphics.queue,
            graphics.limits.min_uniform_buffer_offset_alignment,
            graphics.copy_alignment,
        )?;
        Ok(Self {
            window,
            overlay_window: None,
            submission,
            device: graphics.device,
            limits: graphics.limits,
            info: graphics.info,
            row_alignment: graphics.row_alignment,
            format,
            programs,
            textures,
            storage,
            custom,
            compute,
            readbacks: HashMap::new(),
            next_readback: 1,
            tables: Default::default(),
            retained: Retained::default(),
            replay_target: None,
            compositions: HashMap::new(),
            overlay_retained: Retained::default(),
            overlay_replay_target: None,
            overlay_compositions: HashMap::new(),
            backdrop: None,
            poisoned: false,
        })
    }

    pub(crate) fn set_overlay_window(&mut self, mut window: Option<gpu::Window>) -> Result<()> {
        self.check_ready()?;
        if window.is_some() && self.window.is_none() {
            return Err(
                "Cannot attach an onscreen overlay surface to an offscreen renderer.".into(),
            );
        }
        self.submission.wait_all()?;
        #[cfg(not(all(target_os = "macos", not(feature = "vulkan"))))]
        if let Some(previous) = &mut self.overlay_window {
            previous.dispose(&self.device);
        }
        if let Some(overlay) = &mut window {
            overlay.attach_to_device(&self.device, true)?;
        }
        self.overlay_window = window;
        self.overlay_retained.presented = None;
        self.overlay_compositions.clear();
        Ok(())
    }

    #[cfg(all(target_os = "windows", not(feature = "vulkan")))]
    pub(crate) fn prepare_composition(&mut self) -> Result<()> {
        self.window
            .as_mut()
            .unwrap()
            .prepare_composition(&self.device)
    }

    pub(crate) fn device_name(&self) -> String {
        self.info.name.clone()
    }
    pub(crate) fn max_texture_dimension(&self) -> u32 {
        self.limits.max_texture_dimension_2d
    }
    pub(crate) fn max_texture_array_layers(&self) -> u32 {
        self.limits.max_texture_array_layers.min(256)
    }
    pub(crate) fn max_damage_rects(&self) -> u32 {
        crate::damage::MAX_RECTS as u32
    }

    pub(crate) fn upload_texture(&mut self, width: u32, height: u32, pixels: &[u8]) -> Result<u32> {
        self.textures
            .upload(&self.device, &self.programs, [width, height], pixels)
    }

    pub(crate) fn create_texture(&mut self, width: u32, height: u32, layers: u32) -> Result<u32> {
        self.textures
            .create(&self.device, &self.programs, [width, height], layers)
    }

    pub(crate) fn grow_texture_array(&mut self, id: u32, layers: u32) -> Result<()> {
        self.textures.grow(&self.device, &self.programs, id, layers)
    }

    pub(crate) fn write_texture_regions(
        &mut self,
        id: u32,
        regions: &[[u32; 4]],
        bytes: &[u8],
        layer: u32,
    ) -> Result<()> {
        self.textures.write(id, regions, bytes, layer)
    }

    pub(crate) fn render_vector_texture(
        &mut self,
        width: u32,
        height: u32,
        vertices: &[f32],
        indices: &[u32],
    ) -> Result<u32> {
        self.textures.vector(
            &self.device,
            &self.programs,
            [width, height],
            vertices,
            indices,
        )
    }

    pub(crate) fn render_vector_region(
        &mut self,
        id: u32,
        origin: [u32; 2],
        size: [u32; 2],
        vertices: &[f32],
        indices: &[u32],
        layer: u32,
    ) -> Result<()> {
        self.textures
            .vector_region(id, origin, size, vertices, indices, layer)
    }

    pub(crate) fn release_texture(&mut self, id: u32) {
        self.textures.release(id);
    }
    pub(crate) fn create_storage_buffer(&mut self, bytes: u32) -> Result<u32> {
        self.storage.create(&self.device, bytes)
    }
    pub(crate) fn write_storage_buffer(
        &mut self,
        id: u32,
        offset: u32,
        bytes: &[u8],
    ) -> Result<()> {
        self.storage.write(id, offset, bytes)
    }
    pub(crate) fn release_storage_buffer(&mut self, id: u32) {
        self.storage.release(id);
    }

    pub(crate) fn create_compute_pipeline(
        &mut self,
        source: &str,
        entry_point: &str,
    ) -> Result<u32> {
        self.compute.create_pipeline(
            &self.device,
            &self.limits,
            source,
            entry_point,
            &mut self.programs.pipeline_cache,
        )
    }

    pub(crate) fn release_compute_pipeline(&mut self, id: u32) {
        self.compute.release_pipeline(id);
    }

    pub(crate) fn create_storage_texture(&mut self, size: [u32; 2], format: u32) -> Result<u32> {
        self.compute
            .create_texture(&self.device, &self.limits, size, format)
    }

    pub(crate) fn release_storage_texture(&mut self, id: u32) {
        self.compute.release_texture(id);
    }

    pub(crate) fn dispatch_compute(
        &mut self,
        id: u32,
        bindings: &[u32],
        groups: [u32; 3],
    ) -> Result<u64> {
        if groups
            .iter()
            .any(|&count| count == 0 || count > self.limits.max_compute_workgroups_per_dimension)
        {
            return Err("Invalid compute workgroup count.".into());
        }
        let dispatch =
            self.compute
                .bind_dispatch(&self.device, &self.limits, &self.storage, id, bindings)?;
        self.submit_compute_work(|frame| dispatch.encode(frame, groups))
    }

    pub(crate) fn is_compute_complete(&mut self, serial: u64) -> Result<bool> {
        if serial == 0 || serial > self.submission.serial() {
            return Err("Unknown GPU submission.".into());
        }
        self.submission.is_complete(serial)
    }

    fn submit_compute_work(
        &mut self,
        encode: impl FnOnce(&mut Frame) -> Result<()>,
    ) -> Result<u64> {
        self.check_ready()?;
        let mut frame = self.submission.begin_async()?;
        let ready = self
            .storage
            .prepare(&mut frame)
            .and_then(|()| encode(&mut frame));
        let result = ready.and_then(|()| self.submission.submit(frame, None, false, false));
        if result.is_err() {
            self.poisoned = true;
        }
        result?;
        Ok(self.submission.serial())
    }

    pub(crate) fn begin_buffer_readback(
        &mut self,
        id: u32,
        offset: u32,
        bytes: u32,
    ) -> Result<u32> {
        let source = self
            .storage
            .get(id)
            .cloned()
            .ok_or("Unknown storage buffer.")?;
        let remaining = source
            .size()
            .checked_sub(u64::from(offset))
            .ok_or("Invalid storage buffer read offset.")?;
        let len = if bytes == 0 {
            remaining
        } else {
            u64::from(bytes)
        };
        if !offset.is_multiple_of(4) || len == 0 || !len.is_multiple_of(4) || len > remaining {
            return Err("Invalid storage buffer read range.".into());
        }
        let len = u32::try_from(len)?;
        let ticket = allocate_id(&mut self.next_readback)?;
        let mut readback = Readback::new(&self.device, self.limits.max_buffer_size, len, len, 1)?;
        readback.serial = self.submit_compute_work(|frame| {
            frame.retain(&source);
            frame.retain(&readback.staging);
            source.transition(&mut frame.encoder, wgt::BufferUses::COPY_SRC);
            readback
                .staging
                .buffer
                .transition(&mut frame.encoder, wgt::BufferUses::COPY_DST);
            unsafe {
                frame.encoder.copy_buffer_to_buffer(
                    source.raw(),
                    readback.staging.buffer.raw(),
                    iter::once(hal::BufferCopy {
                        src_offset: u64::from(offset),
                        dst_offset: 0,
                        size: NonZeroU64::new(u64::from(len)).unwrap(),
                    }),
                );
            }
            readback
                .staging
                .buffer
                .transition(&mut frame.encoder, wgt::BufferUses::MAP_READ);
            Ok(())
        })?;
        self.readbacks.insert(ticket, readback);
        Ok(ticket)
    }

    pub(crate) fn begin_texture_readback(&mut self, id: u32) -> Result<u32> {
        let source = self.compute.texture(id)?;
        let spec = source.image.spec;
        let row = spec.size[0] * spec.format.block_copy_size(None).unwrap();
        let pitch = row.next_multiple_of(self.row_alignment);
        let ticket = allocate_id(&mut self.next_readback)?;
        let mut readback = Readback::new(
            &self.device,
            self.limits.max_buffer_size,
            row,
            pitch,
            spec.size[1],
        )?;
        readback.serial = self.submit_compute_work(|frame| {
            frame.retain(&source);
            frame.retain(&readback.staging);
            source.initialize(frame)?;
            source
                .image
                .transition(&mut frame.encoder, wgt::TextureUses::COPY_SRC);
            readback
                .staging
                .buffer
                .transition(&mut frame.encoder, wgt::BufferUses::COPY_DST);
            unsafe {
                frame.encoder.copy_texture_to_buffer(
                    source.image.raw(),
                    wgt::TextureUses::COPY_SRC,
                    readback.staging.buffer.raw(),
                    iter::once(buffer_copy(spec.size, pitch, 0, copy_base(0, 0, 0, 0))),
                );
            }
            readback
                .staging
                .buffer
                .transition(&mut frame.encoder, wgt::BufferUses::MAP_READ);
            Ok(())
        })?;
        self.readbacks.insert(ticket, readback);
        Ok(ticket)
    }

    pub(crate) fn take_readback(&mut self, ticket: u32) -> Result<Option<Readback>> {
        let serial = self
            .readbacks
            .get(&ticket)
            .ok_or("Unknown GPU readback.")?
            .serial;
        match self.submission.is_complete(serial) {
            Ok(true) => Ok(self.readbacks.remove(&ticket)),
            Ok(false) => Ok(None),
            Err(error) => {
                self.readbacks.remove(&ticket);
                Err(error)
            }
        }
    }

    pub(crate) fn memory_stats(&mut self) -> Result<gpu::MemoryStats> {
        self.submission.poll()?;
        Ok(self.device.memory.get())
    }

    pub(crate) fn register_paint_shader(&mut self, id: u32, wgsl: &str) -> Result<()> {
        self.programs.register_paint_shader(&self.device, id, wgsl)
    }

    pub(crate) fn register_backdrop_shader(&mut self, id: u32, wgsl: &str) -> Result<()> {
        self.programs
            .register_backdrop_shader(&self.device, id, wgsl)
    }
    pub(crate) fn load_shader_pack(&mut self, path: &str) -> Result<()> {
        self.programs.load_shader_pack(&self.device, path)
    }

    pub(crate) fn register_custom_pass_shader(
        &mut self,
        id: u32,
        source: &str,
        topology: u32,
    ) -> Result<()> {
        self.custom.register(
            &self.device,
            self.format,
            id,
            source,
            topology,
            &mut self.programs.pipeline_cache,
        )
    }
    pub(crate) fn create_custom_pass(&mut self, config: &[u32]) -> Result<u32> {
        self.custom.create_instance(config)
    }
    pub(crate) fn update_custom_pass(&mut self, id: u32, config: &[u32]) -> Result<()> {
        self.custom.update_instance(id, config)
    }
    pub(crate) fn release_custom_pass(&mut self, id: u32) {
        self.custom.release_instance(id);
    }

    pub(crate) fn render(
        &mut self,
        view: &[f32],
        buffers: &[u32],
        ranges: &[u32],
        bytes: &[u8],
        draws: &[u32],
    ) -> Result<bool> {
        self.check_ready()?;
        let packet = Packet::parse(view, buffers, ranges, bytes, draws)?;
        self.validate(&packet)?;
        let drawable = if let Some(window) = &mut self.window {
            if window.needs_configuration(packet.size) {
                self.submission.wait_all()?;
            }
            let Some(drawable) =
                window.acquire(&self.device, self.submission.fence(), packet.size)?
            else {
                return Ok(false);
            };
            Some(drawable)
        } else {
            None
        };
        let result = self.render_packet(&packet, drawable);
        // A failed GPU operation can leave the CPU's resource usage bookkeeping
        // ahead of the submitted queue. Discard the encoder and require recreation.
        if result.is_err() {
            self.poisoned = true;
        }
        result
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn render_layered(
        &mut self,
        content_dirty: bool,
        view: &[f32],
        buffers: &[u32],
        ranges: &[u32],
        bytes: &[u8],
        draws: &[u32],
        overlay_dirty: bool,
        overlay_view: &[f32],
        overlay_buffers: &[u32],
        overlay_draws: &[u32],
    ) -> Result<bool> {
        self.check_ready()?;
        let packet = Packet::parse(view, buffers, ranges, bytes, draws)?;
        self.validate_tables(&packet)?;
        if content_dirty {
            self.validate_draws(packet.draws, &self.compositions)?;
        }
        let overlay = if overlay_dirty {
            let parsed = OverlayPacket::parse(
                overlay_view,
                overlay_buffers,
                overlay_draws,
                packet.capacities[0],
            )?;
            self.validate_overlay(&parsed)?;
            Some(parsed)
        } else {
            None
        };

        let content_needs_config = content_dirty
            && self
                .window
                .as_ref()
                .is_some_and(|window| window.needs_configuration(packet.size));
        let overlay_needs_config = overlay.as_ref().is_some_and(|ov| {
            self.overlay_window
                .as_ref()
                .is_some_and(|window| window.needs_configuration(ov.size))
        });
        if content_needs_config || overlay_needs_config {
            self.submission.wait_all()?;
        }

        let content_drawable = if content_dirty && let Some(window) = &mut self.window {
            let Some(drawable) =
                window.acquire(&self.device, self.submission.fence(), packet.size)?
            else {
                return Ok(false);
            };
            Some(drawable)
        } else {
            None
        };
        let mut render_overlay = overlay.is_some();
        let overlay_drawable = if let Some(ov) = &overlay
            && let Some(window) = &mut self.overlay_window
        {
            if let Some(drawable) =
                window.acquire(&self.device, self.submission.fence(), ov.size)?
            {
                Some(drawable)
            } else if ov.draws.is_empty() || cfg!(target_os = "linux") {
                // Overlay surface is hidden/unmapped after the last overlay closed;
                // skip overlay presentation without blocking content rendering.
                // On Linux the compositor may take its time to place a popup, and an acquired content image
                // cannot be given back. The window asks for another frame once the popup is ready.
                render_overlay = false;
                self.overlay_retained.presented = None;
                None
            } else {
                drop(content_drawable);
                return Ok(false);
            }
        } else {
            None
        };

        let result = self.render_layered_packets(
            content_dirty,
            &packet,
            content_drawable,
            if render_overlay {
                overlay.as_ref()
            } else {
                None
            },
            overlay_drawable,
        );
        if result.is_err() {
            self.poisoned = true;
        }
        result
    }

    fn check_ready(&self) -> Result<()> {
        if self.poisoned {
            return Err("The HAL renderer must be recreated after an encoding error.".into());
        }
        Ok(())
    }

    fn validate_tables(&self, packet: &Packet<'_>) -> Result<()> {
        if packet
            .size
            .into_iter()
            .any(|dim| dim > self.max_texture_dimension())
            || packet
                .capacities
                .into_iter()
                .any(|size| u64::from(size) > self.limits.max_storage_buffer_binding_size)
            || packet.bytes.len() as u64 > self.limits.max_buffer_size
        {
            return Err("Frame exceeds HAL device limits.".into());
        }
        Ok(())
    }

    fn validate_draws(
        &self,
        draws: &[[u32; 8]],
        compositions: &HashMap<u32, Rc<Target>>,
    ) -> Result<()> {
        let mut index = 0;
        while index < draws.len() {
            let [op, count, id, variant, ..] = draws[index];
            index += 1;
            if count != 0 {
                if self.textures.get(id).is_none() {
                    return Err("Unknown paint texture.".into());
                }
                if variant != 0 && !self.programs.paint.contains_key(&variant) {
                    return Err(format!("Paint shader {variant} is unavailable. Build the native HAL with the application's shader manifest.").into());
                }
            } else if op == BACKDROP {
                let shader_id = crate::draw_stream::Backdrop::decode(&draws[index - 1..])?.shader;
                index += 1;
                if shader_id != 0 && !self.programs.backdrops.contains_key(&shader_id) {
                    return Err(format!("Backdrop shader {shader_id} is unavailable. Register it via registerBackdropShader or include it in the shader pack.").into());
                }
            } else if op == 1 && variant == 0 && !compositions.contains_key(&id) {
                return Err("Missing cached composition.".into());
            }
        }
        Ok(())
    }

    fn validate(&self, packet: &Packet<'_>) -> Result<()> {
        self.validate_tables(packet)?;
        self.validate_draws(packet.draws, &self.compositions)
    }

    fn validate_overlay(&self, overlay: &OverlayPacket<'_>) -> Result<()> {
        if overlay
            .size
            .into_iter()
            .any(|dim| dim > self.max_texture_dimension())
        {
            return Err("Overlay frame exceeds HAL device limits.".into());
        }
        self.validate_draws(overlay.draws, &self.overlay_compositions)
    }

    fn blit_target(
        &self,
        frame: &mut Frame,
        output: &Target,
        target: &gpu::View,
        size: [u32; 2],
    ) -> Result<()> {
        output.image.transition(&mut frame.encoder, SAMPLE);
        begin_pass(
            &mut frame.encoder,
            target,
            size,
            1,
            Some(wgt::Color::TRANSPARENT),
            None,
        )?;
        self.programs.blit.use_pipeline(&mut frame.encoder);
        self.programs.blit.bind(
            &mut frame.encoder,
            0,
            output.sampled.as_ref().unwrap().bind.raw(),
        );
        self.programs.set_index(&mut frame.encoder);
        draw_quad(&mut frame.encoder, 0, 1);
        unsafe { frame.encoder.end_render_pass() };
        Ok(())
    }

    fn render_packet(
        &mut self,
        packet: &Packet<'_>,
        drawable: Option<gpu::Drawable>,
    ) -> Result<bool> {
        self.render_layered_packets(true, packet, drawable, None, None)
    }

    fn render_layered_packets(
        &mut self,
        content_dirty: bool,
        packet: &Packet<'_>,
        content_drawable: Option<gpu::Drawable>,
        overlay: Option<&OverlayPacket<'_>>,
        overlay_drawable: Option<gpu::Drawable>,
    ) -> Result<bool> {
        let size = packet.size;
        let overlay_extents = overlay.and_then(|ov| backdrop_extents(ov.draws));
        let content_extents = content_dirty
            .then(|| backdrop_extents(packet.draws))
            .flatten();
        let backdrop_extents = content_extents
            .into_iter()
            .chain(overlay_extents)
            .reduce(|a, b| {
                std::array::from_fn(|texture| {
                    std::array::from_fn(|axis| a[texture][axis].max(b[texture][axis]))
                })
            });
        let overlay_samples_content = overlay.is_some_and(|ov| samples_content_backdrop(ov.draws));
        if backdrop_extents.is_some() || content_dirty {
            self.prepare_backdrop(backdrop_extents, overlay_samples_content)?;
        }
        let content_projection = Projection {
            logical: packet.logical,
            origin: [0.0; 2],
            clear: packet.color(),
            filter_grid: content_extents.and(backdrop_extents),
        };
        let content_retained_target = if content_dirty
            && content_drawable.as_ref().is_none_or(|surface| {
                packet.dirty.is_some()
                    || content_extents.is_some()
                    || overlay_samples_content
                    || surface.size != size
            }) {
            Some(
                self.retained
                    .prepare(&self.device, &self.programs, self.format, size)?,
            )
        } else {
            None
        };
        let content_dirty_rects = packet.dirty.filter(|_| {
            content_retained_target.is_some() && self.retained.presented == Some(content_projection)
        });
        let damage = content_dirty_rects.and_then(|rects| {
            let scale = PassArea::root(size[0], size[1]).viewport(packet.logical, size)[2];
            let active_compute = self.custom.active_compute_bounds(packet.draws);
            RootDamage::plan(
                packet.draws,
                size,
                scale,
                ChangedPixels::Paint(rects),
                &active_compute,
            )
        });
        let overlay_projection = overlay.map(|ov| Projection {
            logical: ov.logical,
            origin: ov.origin,
            clear: ov.color(),
            filter_grid: overlay_extents.and(backdrop_extents),
        });
        let overlay_retained_target = if let Some(ov) = overlay
            && overlay_drawable
                .as_ref()
                .is_none_or(|surface| overlay_extents.is_some() || surface.size != ov.size)
        {
            Some(self.overlay_retained.prepare(
                &self.device,
                &self.programs,
                self.format,
                ov.size,
            )?)
        } else {
            None
        };
        let overlay_damage = overlay.and_then(|ov| {
            if !ov.content_only
                || !overlay_samples_content
                || self.overlay_retained.presented != overlay_projection
            {
                return None;
            }
            let changed: Regions = damage
                .as_ref()?
                .output
                .iter()
                .map(|&rect| {
                    overlay_inputs(rect, size, packet.logical, ov.size, ov.logical, ov.origin)
                })
                .collect();
            let scale = PassArea::root(ov.size[0], ov.size[1]).viewport(ov.logical, ov.size)[2];
            let active_compute = self.custom.active_compute_bounds(ov.draws);
            RootDamage::plan(
                ov.draws,
                ov.size,
                scale,
                ChangedPixels::BackdropInput(&changed),
                &active_compute,
            )
        });
        let replay_target = Self::replay(
            &self.device,
            &self.programs,
            self.format,
            &mut self.replay_target,
            size,
            damage.as_ref(),
            !content_dirty || content_extents.is_some(),
        )?;
        let overlay_replay_target = if let Some(ov) = overlay {
            Self::replay(
                &self.device,
                &self.programs,
                self.format,
                &mut self.overlay_replay_target,
                ov.size,
                overlay_damage.as_ref(),
                overlay_extents.is_some(),
            )?
        } else {
            None
        };

        let mut frame = self.submission.begin()?;
        let tables = self.upload_tables(&mut frame, packet)?;
        self.textures
            .flush(&self.device, &self.programs, &mut frame)?;
        self.storage.prepare(&mut frame)?;

        let mut dispatched = Vec::new();
        if content_dirty {
            let root = PassArea::root(size[0], size[1]);
            let scale = root.viewport(packet.logical, size)[2];
            dispatched.extend(self.custom.before_render(
                &self.device,
                &mut frame,
                packet.draws,
                scale,
                &self.storage,
            )?);

            for (index, &[op, count, id, capture, _, end, ..]) in
                packet.draws.iter().enumerate().rev()
            {
                if count != 0 || op != 1 || capture == 0 {
                    continue;
                }
                let area = PassArea::marker(&packet.draws[index + 1]);
                let comp_size = [area.width, area.height];
                let output = match self.compositions.get(&id) {
                    Some(current) if current.image.spec.size == comp_size => current.clone(),
                    _ => Rc::new(Target::new(
                        &self.device,
                        &self.programs,
                        comp_size,
                        self.format,
                        COLOR | SAMPLE | wgt::TextureUses::COPY_SRC,
                    )?),
                };
                frame.retain(&output);
                output.image.transition(&mut frame.encoder, COLOR);
                let input = EncodeInput {
                    logical: packet.logical,
                    pixel_size: packet.size,
                    origin: [0.0, 0.0],
                    clear_color: packet.color(),
                    draws: packet.draws,
                    compositions: &self.compositions,
                    backdrop: self.backdrop.as_ref(),
                    backdrop_content: None,
                };
                self.encode(
                    &mut frame,
                    &input,
                    &tables,
                    output.view.raw(),
                    Some(&output.image),
                    area,
                    index + 2..end as usize,
                    None,
                    wgt::Color::TRANSPARENT,
                    true,
                )?;
                output.image.transition(&mut frame.encoder, SAMPLE);
                self.compositions.insert(id, output);
            }

            let drawable_view = content_drawable
                .as_ref()
                .map(|drawable| {
                    view(
                        &self.device,
                        drawable.texture(),
                        self.format,
                        wgt::TextureViewDimension::D2,
                        COLOR,
                        Default::default(),
                    )
                })
                .transpose()?
                .map(|target| frame.temporary(target));
            let input = EncodeInput {
                logical: packet.logical,
                pixel_size: packet.size,
                origin: [0.0, 0.0],
                clear_color: packet.color(),
                draws: packet.draws,
                compositions: &self.compositions,
                backdrop: self.backdrop.as_ref(),
                backdrop_content: None,
            };
            if let Some(output) = &content_retained_target {
                self.encode_retained(
                    &mut frame,
                    &input,
                    &tables,
                    output,
                    replay_target.as_ref(),
                    damage.as_ref(),
                    packet.clear,
                )?;
            }
            if let (Some(surface), Some(target)) = (&content_drawable, drawable_view.as_ref()) {
                transition_texture(
                    &mut frame.encoder,
                    surface.texture(),
                    Default::default(),
                    wgt::TextureUses::UNINITIALIZED,
                    COLOR,
                );
                if let Some(output) = &content_retained_target {
                    self.blit_target(&mut frame, output, target.raw(), surface.size)?;
                } else {
                    self.encode(
                        &mut frame,
                        &input,
                        &tables,
                        target.raw(),
                        None,
                        root,
                        0..packet.draws.len(),
                        None,
                        packet.clear,
                        true,
                    )?;
                }
                transition_texture(
                    &mut frame.encoder,
                    surface.texture(),
                    Default::default(),
                    COLOR,
                    wgt::TextureUses::PRESENT,
                );
            }
        }

        if let Some(ov) = overlay {
            let backdrop_content = if overlay_samples_content {
                let content = content_retained_target
                    .as_ref()
                    .or_else(|| self.retained.current())
                    .ok_or("Split backdrop blur requires retained content.")?;
                Some((content, packet.logical))
            } else {
                None
            };
            let root = PassArea::root(ov.size[0], ov.size[1]);
            let scale = root.viewport_with_origin(ov.logical, ov.size, ov.origin)[2];
            dispatched.extend(self.custom.before_render(
                &self.device,
                &mut frame,
                ov.draws,
                scale,
                &self.storage,
            )?);

            for (index, &[op, count, id, capture, _, end, ..]) in ov.draws.iter().enumerate().rev()
            {
                if count != 0 || op != 1 || capture == 0 {
                    continue;
                }
                let area = PassArea::marker(&ov.draws[index + 1]);
                let comp_size = [area.width, area.height];
                let output = match self.overlay_compositions.get(&id) {
                    Some(current) if current.image.spec.size == comp_size => current.clone(),
                    _ => Rc::new(Target::new(
                        &self.device,
                        &self.programs,
                        comp_size,
                        self.format,
                        COLOR | SAMPLE | wgt::TextureUses::COPY_SRC,
                    )?),
                };
                frame.retain(&output);
                output.image.transition(&mut frame.encoder, COLOR);
                let input = EncodeInput {
                    logical: ov.logical,
                    pixel_size: ov.size,
                    origin: ov.origin,
                    clear_color: ov.color(),
                    draws: ov.draws,
                    compositions: &self.overlay_compositions,
                    backdrop: self.backdrop.as_ref(),
                    backdrop_content: None,
                };
                self.encode(
                    &mut frame,
                    &input,
                    &tables,
                    output.view.raw(),
                    Some(&output.image),
                    area,
                    index + 2..end as usize,
                    None,
                    wgt::Color::TRANSPARENT,
                    true,
                )?;
                output.image.transition(&mut frame.encoder, SAMPLE);
                self.overlay_compositions.insert(id, output);
            }

            let drawable_view = overlay_drawable
                .as_ref()
                .map(|drawable| {
                    view(
                        &self.device,
                        drawable.texture(),
                        self.format,
                        wgt::TextureViewDimension::D2,
                        COLOR,
                        Default::default(),
                    )
                })
                .transpose()?
                .map(|target| frame.temporary(target));
            let input = EncodeInput {
                logical: ov.logical,
                pixel_size: ov.size,
                origin: ov.origin,
                clear_color: ov.color(),
                draws: ov.draws,
                compositions: &self.overlay_compositions,
                backdrop: self.backdrop.as_ref(),
                backdrop_content,
            };
            if let Some(output) = &overlay_retained_target {
                self.encode_retained(
                    &mut frame,
                    &input,
                    &tables,
                    output,
                    overlay_replay_target.as_ref(),
                    overlay_damage.as_ref(),
                    ov.clear,
                )?;
            }
            if let (Some(surface), Some(target)) = (&overlay_drawable, drawable_view.as_ref()) {
                transition_texture(
                    &mut frame.encoder,
                    surface.texture(),
                    Default::default(),
                    wgt::TextureUses::UNINITIALIZED,
                    COLOR,
                );
                if let Some(output) = &overlay_retained_target {
                    self.blit_target(&mut frame, output, target.raw(), surface.size)?;
                } else {
                    self.encode(
                        &mut frame,
                        &input,
                        &tables,
                        target.raw(),
                        None,
                        root,
                        0..ov.draws.len(),
                        None,
                        ov.clear,
                        true,
                    )?;
                }
                transition_texture(
                    &mut frame.encoder,
                    surface.texture(),
                    Default::default(),
                    COLOR,
                    wgt::TextureUses::PRESENT,
                );
            }
        }

        let show_content = content_drawable.as_ref().is_some_and(|surface| {
            self.window
                .as_ref()
                .unwrap()
                .ready_to_present(size, surface.size)
        });
        let show_overlay = match (&overlay_drawable, overlay) {
            (Some(surface), Some(ov)) => self
                .overlay_window
                .as_ref()
                .unwrap()
                .ready_to_present(ov.size, surface.size),
            _ => false,
        };
        let timed = (content_drawable.is_none() && overlay_drawable.is_none())
            || show_content
            || show_overlay;
        let submitted = self.submission.submit_layered(
            frame,
            content_drawable,
            show_content,
            overlay_drawable,
            show_overlay,
            timed,
        )?;
        self.custom.submitted(&dispatched);
        if content_dirty {
            self.retained.presented =
                (content_retained_target.is_some() && submitted).then_some(content_projection);
            if !self.compositions.is_empty() {
                self.compositions.retain(|id, _| {
                    packet
                        .draws
                        .iter()
                        .any(|&[op, n, texture, ..]| n == 0 && op == 1 && texture == *id)
                });
            }
        }
        if let Some(ov) = overlay {
            self.overlay_retained.presented =
                overlay_projection.filter(|_| overlay_retained_target.is_some() && submitted);
            if !self.overlay_compositions.is_empty() {
                self.overlay_compositions.retain(|id, _| {
                    ov.draws
                        .iter()
                        .any(|&[op, n, texture, ..]| n == 0 && op == 1 && texture == *id)
                });
            }
        }
        Ok(submitted)
    }

    fn upload_tables(&mut self, frame: &mut Frame, packet: &Packet<'_>) -> Result<[Rc<Buffer>; 5]> {
        for (index, capacity) in packet.capacities.into_iter().enumerate() {
            let size = u64::from(capacity);
            if self.tables[index]
                .as_ref()
                .is_none_or(|buffer| buffer.size() != size)
            {
                let buffer = Rc::new(Buffer::new(
                    &self.device,
                    size,
                    STORAGE | wgt::BufferUses::COPY_DST,
                )?);
                // The packed capacity includes unused entries. The presenter
                // initializes only the live prefix when a table grows.
                if !packet.ranges.iter().any(|&[table, offset, len]| {
                    table as usize == index && offset == 0 && len == capacity
                }) {
                    buffer.transition(&mut frame.encoder, wgt::BufferUses::COPY_DST);
                    unsafe { frame.encoder.clear_buffer(buffer.raw(), 0..size) };
                    frame.retain(&buffer);
                }
                self.tables[index] = Some(buffer);
            }
        }
        let tables = std::array::from_fn(|index| self.tables[index].as_ref().unwrap().clone());
        for buffer in &tables {
            frame.retain(buffer);
        }
        if !packet.bytes.is_empty() {
            let (staging, base) = frame.upload(packet.bytes)?;
            let mut offset = 0u64;
            let mut copies: Vec<hal::BufferCopy> = Vec::with_capacity(packet.ranges.len().min(32));
            let mut idx = 0usize;
            while idx < packet.ranges.len() {
                let table = packet.ranges[idx][0];
                copies.clear();
                while idx < packet.ranges.len() && packet.ranges[idx][0] == table {
                    let dst = packet.ranges[idx][1];
                    let len = u64::from(packet.ranges[idx][2]);
                    copies.push(hal::BufferCopy {
                        src_offset: base + offset,
                        dst_offset: u64::from(dst),
                        size: std::num::NonZeroU64::new(len).unwrap(),
                    });
                    offset += len;
                    idx += 1;
                }
                let buffer = &tables[table as usize];
                buffer.transition(&mut frame.encoder, wgt::BufferUses::COPY_DST);
                unsafe {
                    frame.encoder.copy_buffer_to_buffer(
                        staging.buffer.raw(),
                        buffer.raw(),
                        copies.iter().copied(),
                    )
                };
            }
        }
        for buffer in &tables {
            buffer.transition(&mut frame.encoder, STORAGE);
        }
        Ok(tables)
    }

    fn prepare_backdrop(&mut self, extents: Option<[[u32; 2]; 2]>, combined: bool) -> Result<()> {
        let Some([original_size, horizontal_size]) = extents else {
            self.backdrop = None;
            return Ok(());
        };
        if self.backdrop.as_ref().is_some_and(|current| {
            current.original.image.spec.size == original_size
                && current.horizontal.image.spec.size == horizontal_size
                && current.combined.is_some() == combined
        }) {
            return Ok(());
        }
        let image = Rc::new(Image::new(
            &self.device,
            ImageSpec {
                size: original_size,
                format: self.format,
                layers: 1,
                mips: 1,
                samples: 1,
                usage: wgt::TextureUses::COPY_DST | SAMPLE,
            },
        )?);
        let original = SampledImage::new(&self.device, &self.programs, image, false, false)?;
        let horizontal = Target::new(
            &self.device,
            &self.programs,
            horizontal_size,
            self.format,
            COLOR | SAMPLE,
        )?;
        let binding = self.programs.bind_images(
            &self.device,
            self.programs.backdrop_layout.raw(),
            &[
                original.view.raw(),
                horizontal.sampled.as_ref().unwrap().view.raw(),
            ],
        )?;
        self.backdrop = Some(Rc::new(Backdrop {
            binding,
            original,
            horizontal,
            combined: combined
                .then(|| {
                    Target::new(
                        &self.device,
                        &self.programs,
                        original_size,
                        self.format,
                        COLOR | SAMPLE,
                    )
                })
                .transpose()?,
        }));
        Ok(())
    }

    fn replay(
        device: &Rc<gpu::Device>,
        programs: &Programs,
        format: wgt::TextureFormat,
        slot: &mut Option<Rc<Target>>,
        size: [u32; 2],
        damage: Option<&RootDamage>,
        keep: bool,
    ) -> Result<Option<Rc<Target>>> {
        if !damage.is_some_and(|d| d.replay != d.output) {
            if !keep {
                *slot = None;
            }
            return Ok(None);
        }
        if slot.as_ref().is_none_or(|t| t.image.spec.size != size) {
            *slot = Some(Rc::new(Target::new(
                device,
                programs,
                size,
                format,
                COLOR | wgt::TextureUses::COPY_SRC,
            )?));
        }
        Ok(slot.clone())
    }

    #[allow(clippy::too_many_arguments)]
    fn encode_retained(
        &self,
        frame: &mut Frame,
        input: &EncodeInput<'_>,
        tables: &[Rc<Buffer>; 5],
        output: &Rc<Target>,
        scratch: Option<&Rc<Target>>,
        damage: Option<&RootDamage>,
        clear: wgt::Color,
    ) -> Result<()> {
        frame.retain(output);
        if damage.is_some_and(|d| d.output.is_empty()) {
            return Ok(());
        }
        let paint = scratch.unwrap_or(output);
        if let Some(scratch) = scratch {
            frame.retain(scratch);
        }
        let clear_attachment = prepare_attachment(damage.is_none(), |usage| {
            paint.image.transition(&mut frame.encoder, usage)
        });
        let [w, h] = input.pixel_size;
        self.encode(
            frame,
            input,
            tables,
            paint.view.raw(),
            Some(&paint.image),
            PassArea::root(w, h),
            0..input.draws.len(),
            damage,
            clear,
            clear_attachment,
        )?;
        if let (Some(scratch), Some(damage)) = (scratch, damage) {
            // The halo contains intermediate-layer pixels. Publish only final output.
            scratch
                .image
                .transition(&mut frame.encoder, wgt::TextureUses::COPY_SRC);
            output
                .image
                .transition(&mut frame.encoder, wgt::TextureUses::COPY_DST);
            for &[x, y, w, h] in &damage.output {
                copy_image(
                    &mut frame.encoder,
                    &scratch.image,
                    &output.image,
                    copy_base(x, y, 0, 0),
                    copy_base(x, y, 0, 0),
                    [w, h],
                );
            }
        }
        Ok(())
    }

    fn clear_rects(&self, frame: &mut Frame, rects: &[Rect], color: &[f32; 4]) -> Result<()> {
        let binding = self.programs.uniform(&self.device, frame, color)?;
        self.programs.clear.use_pipeline(&mut frame.encoder);
        self.programs
            .clear
            .bind(&mut frame.encoder, 0, binding.raw());
        for &rect in rects {
            scissor(&mut frame.encoder, rect);
            draw_quad(&mut frame.encoder, 0, 1);
        }
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    fn encode(
        &self,
        frame: &mut Frame,
        input: &EncodeInput<'_>,
        tables: &[Rc<Buffer>; 5],
        view: &gpu::View,
        target: Option<&Image>,
        area: PassArea,
        range: Range<usize>,
        damage: Option<&RootDamage>,
        clear: wgt::Color,
        clear_attachment: bool,
    ) -> Result<()> {
        let mut filters = damage.map(|d| d.filters.iter());
        let full = [[0, 0, area.width, area.height]];
        let dirty = damage.map_or(&full[..], |d| d.replay.as_slice());
        let programs = &self.programs;
        let size = [area.width, area.height];
        let viewport = area.viewport_with_origin(input.logical, input.pixel_size, input.origin);
        let table_bind = programs.tables(&self.device, frame, &viewport, tables)?;
        begin_pass(
            &mut frame.encoder,
            view,
            size,
            1,
            clear_attachment.then_some(clear),
            None,
        )?;
        set_screen_viewport(&mut frame.encoder, size);
        programs.set_index(&mut frame.encoder);

        let mut bound = None;
        let mut pipeline = None;
        let mut last_clip = None;
        if damage.is_some() && !clear_attachment {
            self.clear_rects(frame, dirty, &input.clear_color)?;
            last_clip = dirty.last().copied();
        }

        let mut index = range.start;
        while index < range.end {
            let entry = &input.draws[index];
            let [start, count, texture, shader, x, y, w, h] = *entry;
            index += 1;
            if count == 0 {
                match start {
                    CUSTOM_PASS => {
                        let pass = CustomPassDraw::markers(entry, &input.draws[index]);
                        index += 1;
                        if self.custom.draw(
                            &self.device,
                            frame,
                            area,
                            viewport[2],
                            pass,
                            dirty,
                            &self.storage,
                        )? {
                            set_screen_viewport(&mut frame.encoder, size);
                            programs.set_index(&mut frame.encoder);
                            pipeline = None;
                            bound = None;
                            last_clip = None;
                        }
                    }
                    BACKDROP => {
                        let sample =
                            crate::draw_stream::Backdrop::decode(&input.draws[index - 1..])?;
                        index += 1;
                        let source = [sample.area.rect()];
                        let output = [sample.scissor];
                        let (reads, writes) = if let Some(steps) = &mut filters {
                            let work = steps.next().expect("one step per root backdrop");
                            (work.source.as_slice(), work.output.as_slice())
                        } else {
                            (&source[..], &output[..])
                        };
                        let mut clips = writes
                            .iter()
                            .filter_map(|&rect| area.scissor(rect))
                            .peekable();
                        if clips.peek().is_some() {
                            let target = target.ok_or("Backdrop requires a retained target.")?;
                            let backdrop = input
                                .backdrop
                                .ok_or("Backdrop requires an initialized backdrop pipeline.")?;
                            frame.retain(backdrop);
                            unsafe { frame.encoder.end_render_pass() };
                            self.filter_backdrop(
                                frame, target, backdrop, area, sample, reads, input,
                            )?;
                            begin_pass(&mut frame.encoder, view, size, 1, None, None)?;
                            set_screen_viewport(&mut frame.encoder, size);
                            programs.set_index(&mut frame.encoder);
                            let viewport = area.backdrop(sample, viewport);
                            let binding =
                                programs.tables(&self.device, frame, &viewport, tables)?;
                            let bd_pipeline = if sample.shader == 0 {
                                programs.backdrop.render.raw()
                            } else {
                                programs.backdrops[&sample.shader].raw()
                            };
                            unsafe { frame.encoder.set_render_pipeline(bd_pipeline) };
                            programs.backdrop.bind_tables(
                                &mut frame.encoder,
                                binding.raw(),
                                tables,
                            );
                            programs
                                .backdrop
                                .bind(&mut frame.encoder, 1, backdrop.binding.raw());
                            for sc in clips {
                                scissor(&mut frame.encoder, sc);
                                draw_quad(&mut frame.encoder, sample.first, 1);
                                last_clip = Some(sc);
                            }
                            pipeline = None;
                            bound = None;
                        }
                    }
                    1 => {
                        let bounds_marker = &input.draws[index];
                        let child = PassArea::marker(bounds_marker);
                        index = y as usize + 1;
                        let Some(output) = input.compositions.get(&texture) else {
                            return Err("Missing composition.".into());
                        };
                        if output.image.spec.size != [child.width, child.height] {
                            return Err("Invalid cached composition size.".into());
                        }
                        frame.retain(output);
                        let binding = programs.uniform(
                            &self.device,
                            frame,
                            &area.composite_3d(child, f32::from_bits(x), viewport, entry, bounds_marker),
                        )?;
                        programs.composite.use_pipeline(&mut frame.encoder);
                        programs
                            .composite
                            .bind(&mut frame.encoder, 0, binding.raw());
                        programs.composite.bind(
                            &mut frame.encoder,
                            1,
                            output.sampled.as_ref().unwrap().bind.raw(),
                        );
                        let sc = [0, 0, size[0], size[1]];
                        scissor(&mut frame.encoder, sc);
                        draw_quad(&mut frame.encoder, 0, 1);
                        last_clip = Some(sc);
                        pipeline = None;
                        bound = None;
                    }
                    _ => unreachable!("Validated draw marker"),
                }
                continue;
            }
            let Some(rect) = area.scissor([x, y, w, h]) else {
                continue;
            };
            let mut clips = dirty
                .iter()
                .filter_map(|&region| intersect(rect, region))
                .peekable();
            if clips.peek().is_none() {
                continue;
            }
            if pipeline != Some(shader) {
                let new = if shader == 0 {
                    programs.quad.render.raw()
                } else {
                    programs.paint[&shader].raw()
                };
                unsafe { frame.encoder.set_render_pipeline(new) };
                if pipeline.is_none() {
                    programs
                        .quad
                        .bind_tables(&mut frame.encoder, table_bind.raw(), tables);
                }
                pipeline = Some(shader);
            }
            if bound != Some(texture) {
                let image = self.textures.get(texture).unwrap();
                frame.retain(image);
                programs.quad.bind(&mut frame.encoder, 1, image.bind.raw());
                bound = Some(texture);
            }
            for sc in clips {
                if last_clip != Some(sc) {
                    scissor(&mut frame.encoder, sc);
                    last_clip = Some(sc);
                }
                draw_quad(&mut frame.encoder, start, count);
            }
        }
        unsafe { frame.encoder.end_render_pass() };
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    fn filter_backdrop(
        &self,
        frame: &mut Frame,
        target: &Image,
        backdrop: &Backdrop,
        area: PassArea,
        sample: crate::draw_stream::Backdrop,
        reads: &[Rect],
        input: &EncodeInput<'_>,
    ) -> Result<()> {
        let source = sample.area;
        let original = &backdrop.original.image;
        target.transition(&mut frame.encoder, wgt::TextureUses::COPY_SRC);
        original.transition(&mut frame.encoder, wgt::TextureUses::COPY_DST);
        // Finish every snapshot before the first write. Two outputs can share input texels.
        for read in reads {
            copy_image(
                &mut frame.encoder,
                target,
                original,
                copy_base(read[0] - area.x, read[1] - area.y, 0, 0),
                copy_base(read[0] - source.x, read[1] - source.y, 0, 0),
                [read[2], read[3]],
            );
        }
        let complete = reads == [source.rect()];
        target.transition(&mut frame.encoder, COLOR);
        original.transition(&mut frame.encoder, SAMPLE);
        let filter_source = if let Some((content, logical)) = input.backdrop_content {
            let combined = backdrop.combined.as_ref().unwrap();
            frame.retain(content);
            content.image.transition(&mut frame.encoder, SAMPLE);
            let clear_combined = prepare_attachment(complete, |usage| {
                combined.image.transition(&mut frame.encoder, usage)
            });
            begin_pass(
                &mut frame.encoder,
                combined.view.raw(),
                combined.image.spec.size,
                1,
                clear_combined.then_some(wgt::Color::TRANSPARENT),
                None,
            )?;
            let extent = [source.width, source.height];
            let local: Regions = reads
                .iter()
                .map(|&[x, y, w, h]| [x - source.x, y - source.y, w, h])
                .collect();
            set_screen_viewport(&mut frame.encoder, extent);
            self.programs.set_index(&mut frame.encoder);
            if !clear_combined {
                self.clear_rects(frame, &local, &[0.0; 4])?;
            }
            self.programs.composite.use_pipeline(&mut frame.encoder);
            let sx = input.pixel_size[0] as f32 / input.logical[0];
            let sy = input.pixel_size[1] as f32 / input.logical[1];
            let [original_width, original_height] = original.spec.size;
            for (image, rect) in [
                (
                    content.sampled.as_ref().unwrap(),
                    [
                        -input.origin[0] * sx - source.x as f32,
                        -input.origin[1] * sy - source.y as f32,
                        logical[0] * sx,
                        logical[1] * sy,
                    ],
                ),
                (
                    &backdrop.original,
                    [0.0, 0.0, original_width as f32, original_height as f32],
                ),
            ] {
                let [x, y, width, height] = rect;
                let binding = self.programs.uniform(
                    &self.device,
                    frame,
                    &[
                        extent[0] as f32,
                        extent[1] as f32,
                        sx.min(sy),
                        1.0,
                        x,
                        y,
                        width,
                        height,
                        0.0,
                        0.0,
                        0.0,
                        0.0,
                        0.5,
                        0.5,
                        0.0,
                        0.0,
                    ],
                )?;
                self.programs
                    .composite
                    .bind(&mut frame.encoder, 0, binding.raw());
                self.programs
                    .composite
                    .bind(&mut frame.encoder, 1, image.bind.raw());
                for &rect in &local {
                    scissor(&mut frame.encoder, rect);
                    draw_quad(&mut frame.encoder, 0, 1);
                }
            }
            unsafe { frame.encoder.end_render_pass() };
            combined.image.transition(&mut frame.encoder, SAMPLE);
            combined.sampled.as_ref().unwrap()
        } else {
            &backdrop.original
        };
        if sample.sigma == 0.0 {
            backdrop
                .horizontal
                .image
                .transition(&mut frame.encoder, SAMPLE);
            return Ok(());
        }
        let size = sample.filter_extent();
        let horizontal = &backdrop.horizontal;
        let clear_horizontal = prepare_attachment(complete, |usage| {
            horizontal.image.transition(&mut frame.encoder, usage)
        });
        let binding = self
            .programs
            .uniform(&self.device, frame, &sample.horizontal())?;
        begin_pass(
            &mut frame.encoder,
            horizontal.view.raw(),
            horizontal.image.spec.size,
            1,
            clear_horizontal.then_some(wgt::Color::TRANSPARENT),
            None,
        )?;
        set_screen_viewport(&mut frame.encoder, size);
        self.programs.horizontal.use_pipeline(&mut frame.encoder);
        self.programs
            .horizontal
            .bind(&mut frame.encoder, 0, binding.raw());
        self.programs
            .horizontal
            .bind(&mut frame.encoder, 1, filter_source.bind.raw());
        self.programs.set_index(&mut frame.encoder);
        // Reduced grids can overlap at an odd edge. This pass replaces pixels without blending.
        for &read in reads {
            scissor(&mut frame.encoder, filter_scissor(sample, read));
            draw_quad(&mut frame.encoder, 0, 1);
        }
        unsafe { frame.encoder.end_render_pass() };
        horizontal.image.transition(&mut frame.encoder, SAMPLE);
        Ok(())
    }

    pub(crate) fn take_gpu_frame_times(&mut self) -> Vec<f64> {
        self.submission.timings().unwrap_or_default()
    }

    pub(crate) fn take_presented_times(&mut self) -> Vec<f64> {
        self.submission.presented_times()
    }

    fn read_target(&self) -> Result<&Rc<Target>> {
        self.retained
            .current()
            .ok_or_else(|| "No retained frame for readback.".into())
    }

    fn read_overlay_target(&self) -> Result<&Rc<Target>> {
        self.overlay_retained
            .current()
            .ok_or_else(|| "No retained overlay frame for readback.".into())
    }

    pub(crate) fn read_size(&self) -> Result<usize> {
        let [width, height] = self.read_target()?.image.spec.size;
        Ok(width as usize * height as usize * 4)
    }

    pub(crate) fn read_overlay_size(&self) -> Result<usize> {
        let [width, height] = self.read_overlay_target()?.image.spec.size;
        Ok(width as usize * height as usize * 4)
    }

    pub(crate) fn read_pixels(&mut self, pixels: &mut [u8]) -> Result<()> {
        self.check_ready()?;
        let output = self.read_target()?.clone();
        self.read_target_pixels(output, pixels)
    }

    pub(crate) fn read_overlay_pixels(&mut self, pixels: &mut [u8]) -> Result<()> {
        self.check_ready()?;
        let output = self.read_overlay_target()?.clone();
        self.read_target_pixels(output, pixels)
    }

    fn read_target_pixels(&mut self, output: Rc<Target>, pixels: &mut [u8]) -> Result<()> {
        let size = output.image.spec.size;
        let row = size[0] * 4;
        let pitch = row.next_multiple_of(self.row_alignment);
        let staging = Rc::new(MappedBuffer::new(
            &self.device,
            u64::from(pitch) * u64::from(size[1]),
            wgt::BufferUses::COPY_DST | wgt::BufferUses::MAP_READ,
        )?);
        let mut frame = self.submission.begin()?;
        frame.retain(&output);
        frame.retain(&staging);
        output
            .image
            .transition(&mut frame.encoder, wgt::TextureUses::COPY_SRC);
        staging
            .buffer
            .transition(&mut frame.encoder, wgt::BufferUses::COPY_DST);
        unsafe {
            frame.encoder.copy_texture_to_buffer(
                output.image.raw(),
                wgt::TextureUses::COPY_SRC,
                staging.buffer.raw(),
                iter::once(buffer_copy(size, pitch, 0, copy_base(0, 0, 0, 0))),
            )
        };
        staging
            .buffer
            .transition(&mut frame.encoder, wgt::BufferUses::MAP_READ);
        let result = self
            .submission
            .submit(frame, None, false, false)
            .and_then(|_| self.submission.wait_all());
        if result.is_err() {
            self.poisoned = true;
        }
        result?;
        let bytes = staging.read();
        for (source, destination) in bytes
            .chunks_exact(pitch as usize)
            .zip(pixels.chunks_exact_mut(row as usize))
        {
            destination.copy_from_slice(&source[..row as usize]);
        }
        Ok(())
    }
}

impl Drop for Renderer {
    fn drop(&mut self) {
        self.submission.drain();
        #[cfg(not(all(target_os = "macos", not(feature = "vulkan"))))]
        if let Some(window) = &mut self.overlay_window {
            window.dispose(&self.device);
        }
        #[cfg(not(all(target_os = "macos", not(feature = "vulkan"))))]
        if let Some(window) = &mut self.window {
            window.dispose(&self.device);
        }
    }
}

fn set_screen_viewport(encoder: &mut gpu::Encoder, [w, h]: [u32; 2]) {
    unsafe {
        encoder.set_viewport(
            &hal::Rect {
                x: 0.0,
                y: 0.0,
                w: w as f32,
                h: h as f32,
            },
            0.0..1.0,
        )
    };
}

fn draw_quad(encoder: &mut gpu::Encoder, start: u32, count: u32) {
    unsafe { encoder.draw_indexed(0, INDEX_COUNT, 0, start, count) };
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_color_pass_transitions_once_even_when_replacing_all_pixels() {
        for initial in [wgt::TextureUses::UNINITIALIZED, SAMPLE, COLOR] {
            for coverage in 0..16 {
                let mut state = initial;
                for i in 0..4 {
                    let complete = coverage & (1 << i) != 0;
                    let previous = state;
                    let mut transitions = 0;
                    let clear = prepare_attachment(complete, |usage| {
                        transitions += 1;
                        std::mem::replace(&mut state, usage)
                    });
                    assert_eq!(transitions, 1);
                    assert_eq!(state, COLOR);
                    assert_eq!(
                        clear,
                        complete || previous == wgt::TextureUses::UNINITIALIZED
                    );
                    // The next pass samples what this one wrote.
                    state = SAMPLE;
                }
            }
        }
    }
}
