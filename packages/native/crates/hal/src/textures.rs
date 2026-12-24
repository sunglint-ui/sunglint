use std::{collections::HashMap, rc::Rc};

use wgpu_hal::CommandEncoder as _;
use wgpu_types as wgt;

use crate::{
    frame::Frame,
    node_api::Result,
    platform as gpu,
    programs::{INDEX_COUNT, Programs, VERTEX_FLOATS},
    resources::{
        COLOR, Image, ImageSpec, Owned, SAMPLE, begin_pass, buffer_copy, copy_base, copy_image,
        image_range, transition_texture,
    },
};

const COPY_DST: wgt::TextureUses = wgt::TextureUses::COPY_DST;
const COPY_SRC: wgt::TextureUses = wgt::TextureUses::COPY_SRC;

pub(crate) struct SampledImage {
    pub bind: Owned<gpu::BindGroup>,
    pub view: Owned<gpu::View>,
    pub image: Rc<Image>,
    writable: bool,
}

impl SampledImage {
    pub fn new(
        device: &Rc<gpu::Device>,
        programs: &Programs,
        image: Rc<Image>,
        array: bool,
        writable: bool,
    ) -> Result<Self> {
        let (dimension, layout) = if array {
            (
                wgt::TextureViewDimension::D2Array,
                programs.array_layout.raw(),
            )
        } else {
            (wgt::TextureViewDimension::D2, programs.image_layout.raw())
        };
        let view = image.view(dimension, SAMPLE, Default::default())?;
        let bind = programs.bind_images(device, layout, &[view.raw()])?;
        Ok(Self {
            bind,
            view,
            image,
            writable,
        })
    }
}

enum Operation {
    Clear(Rc<Image>),
    Write {
        image: Rc<Image>,
        regions: Box<[[u32; 4]]>,
        layer: u32,
        bytes: Box<[u8]>,
    },
    Grow {
        previous: Rc<Image>,
        next: Rc<Image>,
    },
    Raster {
        target: Rc<Image>,
        region: Option<([u32; 2], u32)>,
        size: [u32; 2],
        vertices: Box<[f32]>,
        indices: Box<[u32]>,
    },
}

pub(crate) struct Textures {
    images: HashMap<u32, Rc<SampledImage>>,
    pending: Vec<Operation>,
    next: u32,
    max_dimension: u32,
    max_layers: u32,
    row_alignment: u32,
    samples: u32,
}

impl Textures {
    pub fn new(graphics: &gpu::Graphics, programs: &Programs) -> Result<Self> {
        let blank = texture(&graphics.device, [1, 1], 1, 1, SAMPLE | COPY_DST)?;
        let binding = SampledImage::new(&graphics.device, programs, blank.clone(), true, false)?;
        Ok(Self {
            images: HashMap::from([(0, Rc::new(binding))]),
            pending: vec![Operation::Write {
                image: blank,
                regions: Box::new([[0, 0, 1, 1]]),
                layer: 0,
                bytes: Box::new([0; 4]),
            }],
            next: 1,
            max_dimension: graphics.limits.max_texture_dimension_2d,
            max_layers: graphics.limits.max_texture_array_layers.min(256),
            row_alignment: graphics.row_alignment,
            samples: graphics.samples,
        })
    }

    pub fn get(&self, id: u32) -> Option<&Rc<SampledImage>> {
        self.images.get(&id)
    }

    fn insert(&mut self, entry: SampledImage) -> Result<u32> {
        let id = self.next;
        self.next = id.checked_add(1).ok_or("Texture IDs exhausted.")?;
        self.images.insert(id, Rc::new(entry));
        Ok(id)
    }

    pub fn release(&mut self, id: u32) {
        if id != 0
            && let Some(entry) = self.images.remove(&id)
        {
            let mut dead = vec![entry.image.clone()];
            let mut index = self.pending.len();
            while index > 0 {
                index -= 1;
                let target = match &self.pending[index] {
                    Operation::Clear(image)
                    | Operation::Write { image, .. }
                    | Operation::Raster { target: image, .. }
                    | Operation::Grow { next: image, .. } => image,
                };
                if dead.iter().any(|image| Rc::ptr_eq(image, target))
                    && let Operation::Grow { previous, .. } = self.pending.remove(index)
                {
                    dead.push(previous);
                }
            }
        }
    }

    fn validate_size(&self, size: [u32; 2]) -> Result<()> {
        if size
            .into_iter()
            .all(|dim| dim > 0 && dim <= self.max_dimension)
        {
            Ok(())
        } else {
            Err("Invalid texture extent.".into())
        }
    }

    pub fn upload(
        &mut self,
        device: &Rc<gpu::Device>,
        programs: &Programs,
        size: [u32; 2],
        pixels: &[u8],
    ) -> Result<u32> {
        self.validate_size(size)?;
        validate_pixels(size, pixels)?;
        let mips = u32::BITS - size[0].max(size[1]).leading_zeros();
        let image = texture(device, size, 1, mips, COPY_DST | SAMPLE | COLOR)?;
        let entry = SampledImage::new(device, programs, image.clone(), true, false)?;
        let id = self.insert(entry)?;
        self.pending.push(Operation::Write {
            image,
            regions: Box::new([[0, 0, size[0], size[1]]]),
            layer: 0,
            bytes: pixels.into(),
        });
        Ok(id)
    }

    pub fn create(
        &mut self,
        device: &Rc<gpu::Device>,
        programs: &Programs,
        size: [u32; 2],
        layers: u32,
    ) -> Result<u32> {
        self.validate_size(size)?;
        if !(1..=self.max_layers).contains(&layers) {
            return Err("Invalid texture array layer count.".into());
        }
        let image = texture(
            device,
            size,
            layers,
            1,
            COPY_SRC | COPY_DST | SAMPLE | COLOR,
        )?;
        let entry = SampledImage::new(device, programs, image.clone(), true, true)?;
        let id = self.insert(entry)?;
        self.pending.push(Operation::Clear(image));
        Ok(id)
    }

    pub fn grow(
        &mut self,
        device: &Rc<gpu::Device>,
        programs: &Programs,
        id: u32,
        layers: u32,
    ) -> Result<()> {
        let entry = self.writable(id)?;
        if layers <= entry.image.spec.layers || layers > self.max_layers {
            return Err("Invalid texture array growth.".into());
        }
        let previous = entry.image.clone();
        let next = texture(device, previous.spec.size, layers, 1, previous.spec.usage)?;
        let replacement = SampledImage::new(device, programs, next.clone(), true, true)?;
        self.images.insert(id, Rc::new(replacement));
        self.pending.push(Operation::Grow { previous, next });
        Ok(())
    }

    fn writable(&self, id: u32) -> Result<&Rc<SampledImage>> {
        self.get(id)
            .filter(|image| image.writable)
            .ok_or_else(|| "Expected a writable texture region.".into())
    }

    pub fn write(
        &mut self,
        id: u32,
        regions: &[[u32; 4]],
        pixels: &[u8],
        layer: u32,
    ) -> Result<()> {
        let entry = self.writable(id)?;
        // Validate the entire packet before publishing a single operation.
        let mut remaining = pixels.len();
        for &[x, y, w, h] in regions {
            validate_region(&entry.image, [x, y], [w, h], layer, 0)?;
            remaining = remaining
                .checked_sub(w as usize * h as usize * 4)
                .ok_or("Insufficient texture region bytes.")?;
        }
        if remaining != 0 {
            return Err("Trailing texture region bytes.".into());
        }
        self.pending.push(Operation::Write {
            image: entry.image.clone(),
            regions: regions.into(),
            layer,
            bytes: pixels.into(),
        });
        Ok(())
    }

    pub fn vector(
        &mut self,
        device: &Rc<gpu::Device>,
        programs: &Programs,
        size: [u32; 2],
        vertices: &[f32],
        indices: &[u32],
    ) -> Result<u32> {
        self.validate_size(size)?;
        validate_mesh(vertices, indices)?;
        let image = texture(device, size, 1, 1, SAMPLE | COLOR)?;
        let entry = SampledImage::new(device, programs, image.clone(), true, false)?;
        let id = self.insert(entry)?;
        self.pending.push(Operation::Raster {
            target: image,
            region: None,
            size,
            vertices: vertices.into(),
            indices: indices.into(),
        });
        Ok(id)
    }

    pub fn vector_region(
        &mut self,
        id: u32,
        origin: [u32; 2],
        size: [u32; 2],
        vertices: &[f32],
        indices: &[u32],
        layer: u32,
    ) -> Result<()> {
        let entry = self.writable(id)?;
        validate_region(&entry.image, origin, size, layer, 1)?;
        validate_mesh(vertices, indices)?;
        self.pending.push(Operation::Raster {
            target: entry.image.clone(),
            region: Some((origin, layer)),
            size,
            vertices: vertices.into(),
            indices: indices.into(),
        });
        Ok(())
    }

    pub fn flush(
        &mut self,
        device: &Rc<gpu::Device>,
        programs: &Programs,
        frame: &mut Frame,
    ) -> Result<()> {
        for op in self.pending.drain(..) {
            match op {
                Operation::Clear(image) => {
                    frame.retain(&image);
                    clear_layers(frame, &image, 0)?;
                }
                Operation::Write {
                    image,
                    regions,
                    layer,
                    bytes,
                } => {
                    frame.retain(&image);
                    // The packet is tight on the wire. Align both row pitch and
                    // each region's staging offset according to the device.
                    let alignment = frame.staging_alignment();
                    let layout = |w: u32, h: u32| {
                        let pitch = (w * 4).next_multiple_of(self.row_alignment);
                        (
                            pitch,
                            (u64::from(pitch) * u64::from(h)).next_multiple_of(alignment),
                        )
                    };
                    let length = regions.iter().map(|&[_, _, w, h]| layout(w, h).1).sum();
                    let (staging, mut offset) = frame.staging(length)?;
                    let mut start = 0;
                    let copies = regions.iter().map(|&[x, y, w, h]| {
                        let (pitch, span) = layout(w, h);
                        let end = start + w as usize * h as usize * 4;
                        staging.write_rows(offset, pitch, w, h, &bytes[start..end]);
                        let copy = buffer_copy([w, h], pitch, offset, copy_base(x, y, layer, 0));
                        offset += span;
                        start = end;
                        copy
                    });
                    image.transition(&mut frame.encoder, COPY_DST);
                    unsafe {
                        frame.encoder.copy_buffer_to_texture(
                            staging.buffer.raw(),
                            image.raw(),
                            copies,
                        )
                    };
                    if image.spec.mips > 1 {
                        mipmaps(device, programs, frame, &image)?;
                    } else {
                        image.transition(&mut frame.encoder, SAMPLE);
                    }
                }
                Operation::Grow { previous, next } => {
                    frame.retain(&previous);
                    frame.retain(&next);
                    clear_layers(frame, &next, previous.spec.layers)?;
                    previous.transition(&mut frame.encoder, COPY_SRC);
                    next.transition(&mut frame.encoder, COPY_DST);
                    for layer in 0..previous.spec.layers {
                        let base = copy_base(0, 0, layer, 0);
                        copy_image(
                            &mut frame.encoder,
                            &previous,
                            &next,
                            base.clone(),
                            base,
                            previous.spec.size,
                        );
                    }
                    previous.transition(&mut frame.encoder, SAMPLE);
                    next.transition(&mut frame.encoder, SAMPLE);
                }
                Operation::Raster {
                    target,
                    region,
                    size,
                    vertices,
                    indices,
                } => {
                    let output = match region {
                        Some(_) => texture(device, size, 1, 1, COLOR | COPY_SRC)?,
                        None => target.clone(),
                    };
                    rasterize(
                        device,
                        programs,
                        frame,
                        &output,
                        self.samples,
                        &vertices,
                        &indices,
                    )?;
                    if let Some(([x, y], layer)) = region {
                        output.transition(&mut frame.encoder, COPY_SRC);
                        target.transition(&mut frame.encoder, COPY_DST);
                        copy_with_gutter(&mut frame.encoder, &output, &target, [x, y], layer);
                    }
                    target.transition(&mut frame.encoder, SAMPLE);
                    frame.retain(&output);
                    frame.retain(&target);
                }
            }
        }
        Ok(())
    }
}

fn validate_pixels([width, height]: [u32; 2], bytes: &[u8]) -> Result<()> {
    if u64::from(width) * u64::from(height) * 4 == bytes.len() as u64 {
        Ok(())
    } else {
        Err("Expected tightly packed premultiplied RGBA8 pixels.".into())
    }
}

fn validate_region(
    image: &Image,
    [x, y]: [u32; 2],
    [width, height]: [u32; 2],
    layer: u32,
    gutter: u32,
) -> Result<()> {
    if width == 0
        || height == 0
        || layer >= image.spec.layers
        || x < gutter
        || y < gutter
        || u64::from(x) + u64::from(width) + u64::from(gutter) > u64::from(image.spec.size[0])
        || u64::from(y) + u64::from(height) + u64::from(gutter) > u64::from(image.spec.size[1])
    {
        Err("Texture region is out of bounds.".into())
    } else {
        Ok(())
    }
}

fn validate_mesh(vertices: &[f32], indices: &[u32]) -> Result<()> {
    let count = vertices.len() / VERTEX_FLOATS;
    if !vertices.len().is_multiple_of(VERTEX_FLOATS)
        || !indices.len().is_multiple_of(3)
        || indices.len() > u32::MAX as usize
        || indices.iter().any(|&index| index as usize >= count)
        || !vertices.iter().all(|value| value.is_finite())
    {
        Err("Invalid vector triangle mesh.".into())
    } else {
        Ok(())
    }
}

fn texture(
    device: &Rc<gpu::Device>,
    size: [u32; 2],
    layers: u32,
    mips: u32,
    usage: wgt::TextureUses,
) -> Result<Rc<Image>> {
    Ok(Rc::new(Image::new(
        device,
        ImageSpec {
            size,
            format: gpu::RGBA,
            layers,
            mips,
            samples: 1,
            usage,
        },
    )?))
}

fn clear_layers(frame: &mut Frame, image: &Image, base: u32) -> Result<()> {
    image.transition(&mut frame.encoder, COLOR);
    for layer in base..image.spec.layers {
        let view = frame.temporary(image.view(
            wgt::TextureViewDimension::D2,
            COLOR,
            image_range(0, Some(1), layer, Some(1)),
        )?);
        begin_pass(
            &mut frame.encoder,
            view.raw(),
            image.spec.size,
            1,
            Some(wgt::Color::TRANSPARENT),
            None,
        )?;
        unsafe { frame.encoder.end_render_pass() };
    }
    image.transition(&mut frame.encoder, SAMPLE);
    Ok(())
}

fn mipmaps(
    device: &Rc<gpu::Device>,
    programs: &Programs,
    frame: &mut Frame,
    image: &Rc<Image>,
) -> Result<()> {
    for level in 1..image.spec.mips {
        let src_range = image_range(level - 1, Some(1), 0, Some(1));
        let dst_range = image_range(level, Some(1), 0, Some(1));
        if level == 1 {
            transition_texture(
                &mut frame.encoder,
                image.raw(),
                src_range,
                COPY_DST,
                SAMPLE,
            );
        }
        transition_texture(
            &mut frame.encoder,
            image.raw(),
            dst_range,
            COPY_DST,
            COLOR,
        );
        let src = frame.temporary(image.view(wgt::TextureViewDimension::D2, SAMPLE, src_range)?);
        let dst = frame.temporary(image.view(wgt::TextureViewDimension::D2, COLOR, dst_range)?);
        let binding = frame.temporary(programs.bind_images(
            device,
            programs.image_layout.raw(),
            &[src.raw()],
        )?);
        let size = image.spec.size.map(|dim| (dim >> level).max(1));
        begin_pass(
            &mut frame.encoder,
            dst.raw(),
            size,
            1,
            Some(wgt::Color::TRANSPARENT),
            None,
        )?;
        programs.mip.use_pipeline(&mut frame.encoder);
        programs.mip.bind(&mut frame.encoder, 0, binding.raw());
        programs.set_index(&mut frame.encoder);
        unsafe {
            frame.encoder.draw_indexed(0, INDEX_COUNT, 0, 0, 1);
            frame.encoder.end_render_pass();
        }
        transition_texture(&mut frame.encoder, image.raw(), dst_range, COLOR, SAMPLE);
    }
    image.state.set(SAMPLE);
    Ok(())
}

fn rasterize(
    device: &Rc<gpu::Device>,
    programs: &Programs,
    frame: &mut Frame,
    output: &Rc<Image>,
    samples: u32,
    vertices: &[f32],
    indices: &[u32],
) -> Result<()> {
    let size = output.spec.size;
    let vertex = if indices.is_empty() {
        None
    } else {
        Some(frame.upload(bytemuck::cast_slice(vertices))?)
    };
    let index = if indices.is_empty() {
        None
    } else {
        Some(frame.upload(bytemuck::cast_slice(indices))?)
    };
    output.transition(&mut frame.encoder, COLOR);
    frame.retain(output);
    let target =
        frame.temporary(output.view(wgt::TextureViewDimension::D2, COLOR, Default::default())?);
    let msaa = if samples > 1 {
        let texture = Rc::new(Image::new(
            device,
            ImageSpec {
                samples,
                usage: COLOR,
                ..output.spec
            },
        )?);
        texture.transition(&mut frame.encoder, COLOR);
        frame.retain(&texture);
        Some(frame.temporary(texture.view(
            wgt::TextureViewDimension::D2,
            COLOR,
            Default::default(),
        )?))
    } else {
        None
    };
    let attachment = msaa.as_ref().unwrap_or(&target);
    let resolve = msaa.as_ref().map(|_| target.raw());
    begin_pass(
        &mut frame.encoder,
        attachment.raw(),
        size,
        samples,
        Some(wgt::Color::TRANSPARENT),
        resolve,
    )?;
    if let (Some((vertex, vo)), Some((index, io))) = (vertex, index) {
        programs.mesh.use_pipeline(&mut frame.encoder);
        unsafe {
            frame
                .encoder
                .set_vertex_buffer(0, vertex.buffer.binding(vo, size_of_val(vertices) as u64));
            frame.encoder.set_index_buffer(
                index.buffer.binding(io, size_of_val(indices) as u64),
                wgt::IndexFormat::Uint32,
            );
            frame.encoder.draw_indexed(0, indices.len() as u32, 0, 0, 1);
        }
    }
    unsafe { frame.encoder.end_render_pass() };
    Ok(())
}

fn copy_with_gutter(
    encoder: &mut gpu::Encoder,
    source: &Image,
    target: &Image,
    [x, y]: [u32; 2],
    layer: u32,
) {
    let [w, h] = source.spec.size;
    let columns = [(0, x - 1, 1), (0, x, w), (w - 1, x + w, 1)];
    let rows = [(0, y - 1, 1), (0, y, h), (h - 1, y + h, 1)];
    for (sy, dy, height) in rows {
        for (sx, dx, width) in columns {
            copy_image(
                encoder,
                source,
                target,
                copy_base(sx, sy, 0, 0),
                copy_base(dx, dy, layer, 0),
                [width, height],
            );
        }
    }
}
