//! Direct GPU draw table emitter for `sunglint-scene-core`.
//!
//! Walks Block A (topology), Block C (computed geometry), Block D (hot paint), and sparse
//! cold-paint / presentation / glyph side-tables directly inside Rust/WASM, populating the
//! exact GPU tables consumed by Sunglint's Metal, D3D12, Vulkan, WebGPU, and WebGL 2 presenters
//! (`order`, `instances`, `rects`, `anchors`, `batches`) plus exact unioned world-space partial
//! damage.
//!
//! Dependencies point down this list; a module never uses one above it:
//!
//! - `frame`: drives one frame, choosing between `inplace` and `walk`
//! - `walk` -> `paint`: tree traversal, then the quads of one node
//! - `inplace`, `query`: O(dirty) patches, and reads between frames
//! - `summary` -> `state`: the frame result, and what persists between frames
//! - `context`, `retained`: per-walk state, and per-node memory of the last frame
//! - `tables`, `slots`, `math`: GPU buffers, stable slot allocation, pure helpers

mod context;
mod frame;
mod inplace;
mod math;
mod paint;
mod query;
mod retained;
mod slots;
mod state;
mod summary;
mod tables;
#[cfg(test)]
mod tests;
mod walk;

pub(crate) use math::transform_aabb_f64;
pub use state::DirectDrawState;
pub use summary::DrawSummary;
pub use tables::{
    DRAW_ANCHOR_WORDS, DRAW_BATCH_WORDS, DRAW_INSTANCE_WORDS, DRAW_ORDER_WORDS, DRAW_RECT_WORDS,
    DRAW_TABLE_ANCHORS, DRAW_TABLE_BATCHES, DRAW_TABLE_INSTANCES, DRAW_TABLE_ORDER, DRAW_TABLE_RECTS,
    DrawTable, DrawTableBacking,
};
