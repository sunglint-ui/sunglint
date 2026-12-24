use wgpu_types as wgt;

// These layouts drive both the HAL descriptors and the offline binding maps.
pub(crate) enum Bindings {
    Uniform,
    Tables,
    Array,
    Image,
    Backdrop,
}

impl Bindings {
    pub(crate) fn entries(&self) -> &'static [wgt::BindGroupLayoutEntry] {
        use wgt::{BufferBindingType, TextureViewDimension};

        const UNIFORM: wgt::BindGroupLayoutEntry = buffer(0, BufferBindingType::Uniform);
        const SAMPLER: wgt::BindGroupLayoutEntry = wgt::BindGroupLayoutEntry {
            binding: 0,
            visibility: wgt::ShaderStages::FRAGMENT,
            ty: wgt::BindingType::Sampler(wgt::SamplerBindingType::Filtering),
            count: None,
        };
        const IMAGE: wgt::BindGroupLayoutEntry = image(1, TextureViewDimension::D2);
        const TABLE: BufferBindingType = BufferBindingType::Storage { read_only: true };
        const TABLES: &[wgt::BindGroupLayoutEntry] = &[
            UNIFORM,
            buffer(1, TABLE),
            buffer(2, TABLE),
            buffer(3, TABLE),
            buffer(4, TABLE),
            buffer(5, TABLE),
        ];
        const ARRAY: wgt::BindGroupLayoutEntry = image(1, TextureViewDimension::D2Array);
        const FILTERED: wgt::BindGroupLayoutEntry = image(2, TextureViewDimension::D2);

        match self {
            Self::Uniform => &[UNIFORM],
            Self::Tables => TABLES,
            Self::Array => &[SAMPLER, ARRAY],
            Self::Image => &[SAMPLER, IMAGE],
            Self::Backdrop => &[SAMPLER, IMAGE, FILTERED],
        }
    }
}

#[derive(Clone, Copy)]
pub(crate) enum ShaderLayout {
    Quad,
    Backdrop,
    Surface,
    Image,
    Clear,
    Mesh,
}

impl ShaderLayout {
    pub(crate) fn groups(self) -> &'static [Bindings] {
        use Bindings::*;

        match self {
            Self::Quad => &[Tables, Array],
            Self::Backdrop => &[Tables, Backdrop],
            Self::Surface => &[Uniform, Image],
            Self::Image => &[Image],
            Self::Clear => &[Uniform],
            Self::Mesh => &[],
        }
    }

    pub(crate) const fn has_tables(self) -> bool {
        matches!(self, Self::Quad | Self::Backdrop)
    }
}

pub(crate) const MESH_VERTEX_FLOATS: usize = 6;
pub(crate) const MESH_ATTRIBUTES: [wgt::VertexAttribute; 2] = [
    wgt::VertexAttribute {
        format: wgt::VertexFormat::Float32x2,
        offset: 0,
        shader_location: 0,
    },
    wgt::VertexAttribute {
        format: wgt::VertexFormat::Float32x4,
        offset: 8,
        shader_location: 1,
    },
];

const fn buffer(binding: u32, ty: wgt::BufferBindingType) -> wgt::BindGroupLayoutEntry {
    wgt::BindGroupLayoutEntry {
        binding,
        visibility: wgt::ShaderStages::VERTEX_FRAGMENT,
        ty: wgt::BindingType::Buffer {
            ty,
            has_dynamic_offset: false,
            min_binding_size: None,
        },
        count: None,
    }
}

const fn image(
    binding: u32,
    view_dimension: wgt::TextureViewDimension,
) -> wgt::BindGroupLayoutEntry {
    wgt::BindGroupLayoutEntry {
        binding,
        visibility: wgt::ShaderStages::FRAGMENT,
        ty: wgt::BindingType::Texture {
            sample_type: wgt::TextureSampleType::Float { filterable: true },
            view_dimension,
            multisampled: false,
        },
        count: None,
    }
}
