use lyon_tessellation::math::point;
use lyon_tessellation::{BuffersBuilder, FillOptions, FillTessellator, FillVertex, VertexBuffers};

#[derive(Default)]
pub struct Mesh {
    pub points: Vec<[f64; 2]>,
    pub indices: Vec<u32>,
}

/// Tessellate closed contours as one fill. Ends are exclusive point offsets.
pub fn tessellate_contours(
    coordinates: &[f64],
    ends: &[u32],
    even_odd: bool,
) -> Result<Mesh, Box<dyn std::error::Error>> {
    let (points, remainder) = coordinates.as_chunks::<2>();
    if !remainder.is_empty() {
        return Err("Expected pairs of vector coordinates.".into());
    }
    let mut start = 0;
    for &end in ends {
        let end = end as usize;
        if end < start + 3 || end > points.len() {
            return Err("Invalid vector contour end.".into());
        }
        start = end;
    }
    if start != points.len() {
        return Err("Vector contours must account for every point.".into());
    }
    let Some(&first) = points.first() else {
        return Ok(Mesh::default());
    };

    let mut min = first;
    let mut max = first;
    for &[x, y] in points {
        if !x.is_finite() || !y.is_finite() {
            return Err("Vector coordinates must be finite.".into());
        }
        min = [min[0].min(x), min[1].min(y)];
        max = [max[0].max(x), max[1].max(y)];
    }

    // Use the same local space for all contours, including holes. Center and scale
    // in f64 so Lyon's f32 input retains detail far from the SVG origin.
    let origin = [min[0].midpoint(max[0]), min[1].midpoint(max[1])];
    let extent = (origin[0] - min[0])
        .max(max[0] - origin[0])
        .max(origin[1] - min[1])
        .max(max[1] - origin[1]);
    if extent == 0.0 {
        return Ok(Mesh::default());
    }
    let local = |[x, y]: [f64; 2]| {
        point(
            ((x - origin[0]) / extent) as f32,
            ((y - origin[1]) / extent) as f32,
        )
    };
    let options = if even_odd {
        FillOptions::even_odd()
    } else {
        FillOptions::non_zero()
    };
    // Curves are already flattened. The remaining tolerance is for Lyon's
    // intersection handling in coordinates bounded by one.
    let options = options.with_tolerance(f32::EPSILON * 2.0);
    let mut mesh = VertexBuffers::<[f64; 2], u32>::new();
    let mut output = BuffersBuilder::new(&mut mesh, |vertex: FillVertex| {
        let [x, y] = vertex.position().to_array();
        [
            f64::from(x)
                .mul_add(extent, origin[0])
                .clamp(min[0], max[0]),
            f64::from(y)
                .mul_add(extent, origin[1])
                .clamp(min[1], max[1]),
        ]
    });
    let mut tessellator = FillTessellator::new();
    let mut path = tessellator.builder(&options, &mut output);
    start = 0;
    for &end in ends {
        let end = end as usize;
        path.begin(local(points[start]));
        for &p in &points[start + 1..end] {
            path.line_to(local(p));
        }
        path.end(true);
        start = end;
    }
    path.build()?;
    Ok(Mesh {
        points: mesh.vertices,
        indices: mesh.indices,
    })
}
