use std::cell::RefCell;
use std::ffi::c_void;
use std::ptr::{NonNull, null_mut};

use std::sync::Arc;

use sunglint_text_core::{
    AtlasGlyphRegistry, AtlasGlyphSlot, DocRunSpan, EmitOutcome, EmitPreparedParams, OverflowMode,
    PlatformShaper, PreparedParagraph, PreparedText, TextDirection, UnifiedTextCache,
    WhiteSpaceMode, WordGlyphCache, emit_prepared_lines, wrap_editor_text,
};
use napi_sys::*;

use crate::js::{Object, boolean, count, element, number, wide_string};
use crate::node_api::{Call, Result, check, typed_array, value};
use crate::text_measurement::PlatformFont;

const PREPARED_TAG: napi_type_tag = napi_type_tag {
    lower: 0x71a4_2c8e_9b5f_1102,
    upper: 0x3e6d_8a44_c201_77f9,
};

const PARAGRAPH_TAG: napi_type_tag = napi_type_tag {
    lower: 0x92c1_4e77_a305_881b,
    upper: 0x55d0_f12a_6b9c_4403,
};

thread_local! {
    static TEXT_CACHE: RefCell<UnifiedTextCache> = RefCell::new(UnifiedTextCache::default());
    static WORD_CACHE: RefCell<WordGlyphCache> = RefCell::new(WordGlyphCache::default());
}

// A font can be shared across windows. Atlas cells, local page ids and UVs
// have meaning only inside the GlyphResidency object that issued them.
const ATLAS: crate::js::NativeSlot<RefCell<AtlasGlyphRegistry>> =
    unsafe { crate::js::NativeSlot::new(0x6731_8217_bef4_4599, 0x8ded_236a_9732_7da1) };

fn registry(env: napi_env, owner: napi_value) -> Result<NonNull<RefCell<AtlasGlyphRegistry>>> {
    match ATLAS.get(env, owner)? {
        Some(slot) => Ok(slot),
        None => ATLAS.attach(env, owner, RefCell::default()),
    }
}

pub fn clear_core_cache() -> usize {
    WORD_CACHE.with_borrow_mut(WordGlyphCache::clear);
    TEXT_CACHE.with_borrow_mut(UnifiedTextCache::clear)
}

pub fn shrink_core_cache(level: u32) -> usize {
    if level >= 2 {
        WORD_CACHE.with_borrow_mut(WordGlyphCache::clear);
    }
    TEXT_CACHE.with_borrow_mut(|cache| cache.shrink(level))
}

struct NativePrepared<F> {
    prepared: PreparedText,
    font_ref: napi_ref,
    font_ptr: NonNull<F>,
}

unsafe extern "C" fn finalize_prepared<F>(env: napi_env, data: *mut c_void, _: *mut c_void) {
    let boxed = unsafe { Box::from_raw(data.cast::<NativePrepared<F>>()) };
    if !boxed.font_ref.is_null() {
        unsafe {
            napi_delete_reference(env, boxed.font_ref);
        }
    }
    drop(boxed);
}

fn unwrap_prepared<F>(env: napi_env, handle: napi_value) -> Result<NonNull<NativePrepared<F>>> {
    let mut tagged = false;
    check(
        unsafe { napi_check_object_type_tag(env, handle, &PREPARED_TAG, &mut tagged) },
        "check native prepared text type",
    )?;
    if !tagged {
        return Err("Expected a native prepared text handle.".into());
    }
    let mut data = null_mut();
    check(
        unsafe { napi_unwrap(env, handle, &mut data) },
        "unwrap native prepared text",
    )?;
    NonNull::new(data.cast::<NativePrepared<F>>())
        .ok_or_else(|| "Native prepared text handle is missing.".into())
}

fn raw_double(env: napi_env, input: napi_value) -> Result<f64> {
    let mut out = 0.0;
    check(
        unsafe { napi_get_value_double(env, input, &mut out) },
        "read JS double",
    )?;
    Ok(out)
}

fn parse_max_lines(env: napi_env, input: napi_value) -> Result<usize> {
    let value = raw_double(env, input)?;
    if value.is_nan() || value <= 0.0 {
        return Ok(0);
    }
    if !value.is_finite() || value >= usize::MAX as f64 {
        return Ok(usize::MAX);
    }
    Ok(value.floor() as usize)
}

fn parse_mode(env: napi_env, input: napi_value) -> Result<WhiteSpaceMode> {
    let raw = number(env, input)?;
    if raw >= 1.0 {
        Ok(WhiteSpaceMode::PreWrap)
    } else {
        Ok(WhiteSpaceMode::Normal)
    }
}

/// Transfer only reusable, device-independent word positions. The borrow ends
/// before creating JS results. No JS object or font handle enters the table.
pub fn prepare_glyph_words<F: PlatformFont>(call: Call<2>) -> Result<napi_value>
where
    for<'a> &'a F: PlatformShaper<FontKey = ()>,
{
    let env = call.env;
    let [handle, input] = call.args;
    let face = unsafe { F::unwrap_from_js(env, handle)?.as_ref() };
    let count = count(env, input)?;
    let mut words = Vec::new();
    words.try_reserve_exact(count as usize)?;
    for i in 0..count {
        words.push(wide_string(env, element(env, input, i)?)?);
    }
    let plans =
        WORD_CACHE.with_borrow_mut(|cache| cache.prepare_words(&face, (), face.id(), &words));
    let Some(plans) = plans else {
        return value("rejected word font", |out| unsafe {
            napi_get_undefined(env, out)
        });
    };
    let result = value("create word plans", |out| unsafe {
        napi_create_array_with_length(env, plans.len(), out)
    })?;
    for (index, plan) in plans.into_iter().enumerate() {
        let item = if let Some(plan) = plan {
            let word = Object::new(env)?;
            word.number(c"spaceFace", f64::from(plan.space_face))?;
            word.number(c"spaceId", f64::from(plan.space_id))?;
            word.number(c"afterSpace", plan.after_space)?;
            word.number(c"advance", plan.advance)?;
            word.number(c"deltaR", plan.delta_r)?;
            let len = plan.glyphs.len() * 4;
            let data = typed_array(
                env,
                TypedarrayType::float64_array,
                len,
                len * size_of::<f64>(),
                |out| {
                    let values = plan
                        .glyphs
                        .iter()
                        .flat_map(|g| [f64::from(g.face), f64::from(g.glyph_id), g.x, g.y]);
                    for (slot, num) in out.chunks_exact_mut(size_of::<f64>()).zip(values) {
                        slot.copy_from_slice(&num.to_ne_bytes());
                    }
                    Ok(())
                },
            )?;
            word.set(c"glyphs", data)?;
            word.handle
        } else {
            value("rejected word", |out| unsafe { napi_get_null(env, out) })?
        };
        check(
            unsafe { napi_set_element(env, result, index as u32, item) },
            "set word plan",
        )?;
    }
    Ok(result)
}

fn pack_prepared_text<F: PlatformFont>(
    env: napi_env,
    font_handle: napi_value,
    font_ptr: NonNull<F>,
    utf16: &[u16],
    prepared: PreparedText,
) -> Result<napi_value> {
    let ideal_width = prepared.ideal_width();
    let uniform_vertical = prepared.uniform_vertical();
    let ascent = prepared.font_ascent();
    let descent = prepared.font_descent();
    let normalized_changed = prepared.normalized_utf16() != utf16;
    let normalized_js = if normalized_changed {
        let norm = prepared.normalized_utf16();
        let len = isize::try_from(norm.len())?;
        Some(value("create normalized text string", |out| unsafe {
            napi_create_string_utf16(env, norm.as_ptr(), len, out)
        })?)
    } else {
        None
    };

    // Pin the JS font handle for the lifetime of this wrapped NativePrepared.
    let mut font_ref = null_mut();
    check(
        unsafe { napi_create_reference(env, font_handle, 1, &mut font_ref) },
        "pin native font handle for prepared text",
    )?;

    let handle_obj = Object::new(env)?.handle;
    if let Err(err) = check(
        unsafe { napi_type_tag_object(env, handle_obj, &PREPARED_TAG) },
        "tag native prepared text",
    ) {
        unsafe { napi_delete_reference(env, font_ref) };
        return Err(err);
    }

    let boxed = Box::into_raw(Box::new(NativePrepared::<F> {
        prepared,
        font_ref,
        font_ptr,
    }));
    let wrap_status = unsafe {
        napi_wrap(
            env,
            handle_obj,
            boxed.cast(),
            Some(finalize_prepared::<F>),
            null_mut(),
            null_mut(),
        )
    };
    if let Err(err) = check(wrap_status, "wrap native prepared text") {
        let recovered = unsafe { Box::from_raw(boxed) };
        unsafe { napi_delete_reference(env, recovered.font_ref) };
        drop(recovered);
        return Err(err);
    }

    let uniform_js = value("create uniformVertical boolean", |out| unsafe {
        napi_get_boolean(env, uniform_vertical, out)
    })?;

    let result = Object::new(env)?;
    result.set(c"handle", handle_obj)?;
    if let Some(norm) = normalized_js {
        result.set(c"normalizedText", norm)?;
    }
    result.number(c"idealWidth", ideal_width)?;
    result.set(c"uniformVertical", uniform_js)?;
    result.number(c"ascent", ascent)?;
    result.number(c"descent", descent)?;
    Ok(result.handle)
}

/// `prepareNativeText(font, text, mode)` -> `{ handle, normalizedText?, idealWidth, uniformVertical, ascent, descent }`
pub fn prepare_text<F: PlatformFont>(call: Call<3>) -> Result<napi_value>
where
    for<'a> &'a F: PlatformShaper<FontKey = ()>,
{
    let env = call.env;
    let [font_handle, text_val, mode_val] = call.args;
    let font_ptr = F::unwrap_from_js(env, font_handle)?;
    let utf16 = wide_string(env, text_val)?;
    let mode = parse_mode(env, mode_val)?;

    let prepared = TEXT_CACHE.with_borrow_mut(|cache| {
        let face = unsafe { font_ptr.as_ref() };
        PreparedText::prepare(&face, cache, (), face.id(), &utf16, mode)
    })?;

    pack_prepared_text(env, font_handle, font_ptr, &utf16, prepared)
}

/// Zero-handle single-line text metrics fast path.
///
/// `prepareNativeTextInto(font, text, flags, outMeta)`:
/// - `flags & 1`: `PreWrap` (vs `Normal`)
/// - `flags & 2`: `tabularNums` (single-line ASCII tabular digit metrics)
/// - `flags & 4`: `probeOnly` (on miss returns `null` instead of wrapping a `NativePrepared` handle)
///
/// On fast-path hit, writes `[idealWidth, ascent, descent, 1]` into `outMeta: Float64Array(>=4)`
/// and returns `undefined` with zero Rust/JS handle allocation or `napi_wrap` finalizer.
pub fn prepare_text_into<F: PlatformFont>(call: Call<4>) -> Result<napi_value>
where
    for<'a> &'a F: PlatformShaper<FontKey = ()>,
{
    let env = call.env;
    let [font_handle, text_val, flags_val, out_val] = call.args;
    let font_ptr = F::unwrap_from_js(env, font_handle)?;
    let flags = number(env, flags_val)? as u32;
    let mode = if (flags & 1) != 0 {
        WhiteSpaceMode::PreWrap
    } else {
        WhiteSpaceMode::Normal
    };
    let tabular_nums = (flags & 2) != 0;
    let probe_only = (flags & 4) != 0;

    let mut str_len = 0usize;
    check(
        unsafe { napi_get_value_string_utf16(env, text_val, null_mut(), 0, &mut str_len) },
        "read JS string length",
    )?;
    let mut stack_buf = [0u16; 256];
    let mut heap_buf: Vec<u16>;
    let utf16: &[u16] = if str_len < stack_buf.len() {
        if str_len > 0 {
            let mut written = 0usize;
            check(
                unsafe {
                    napi_get_value_string_utf16(
                        env,
                        text_val,
                        stack_buf.as_mut_ptr(),
                        str_len + 1,
                        &mut written,
                    )
                },
                "read JS UTF-16 string",
            )?;
            &stack_buf[..written]
        } else {
            &[]
        }
    } else {
        heap_buf = vec![0u16; str_len + 1];
        let mut written = 0usize;
        check(
            unsafe {
                napi_get_value_string_utf16(
                    env,
                    text_val,
                    heap_buf.as_mut_ptr(),
                    heap_buf.len(),
                    &mut written,
                )
            },
            "read JS UTF-16 string",
        )?;
        heap_buf.truncate(written);
        &heap_buf
    };

    let simple = TEXT_CACHE.with_borrow_mut(|cache| {
        let face = unsafe { font_ptr.as_ref() };
        PreparedText::measure_simple_single_line(&face, cache, (), face.id(), utf16, mode, tabular_nums)
    })?;

    if let Some((ideal_width, ascent, descent)) = simple {
        let out = unsafe {
            typed_array_slice_mut::<f64>(env, out_val, TypedarrayType::float64_array, "outMeta")?
        };
        if out.len() < 4 {
            return Err("prepareNativeTextInto output buffer requires at least 4 f64 elements.".into());
        }
        out[0] = ideal_width;
        out[1] = ascent;
        out[2] = descent;
        out[3] = 1.0;
        return value("undefined", |res| unsafe { napi_get_undefined(env, res) });
    }

    if probe_only {
        return value("null", |res| unsafe { napi_get_null(env, res) });
    }

    let prepared = TEXT_CACHE.with_borrow_mut(|cache| {
        let face = unsafe { font_ptr.as_ref() };
        PreparedText::prepare(&face, cache, (), face.id(), utf16, mode)
    })?;
    pack_prepared_text(env, font_handle, font_ptr, utf16, prepared)
}

/// `countNativeTextLines(handle, maxWidth, maxLines)` -> `number` (zero-allocation line count)
pub fn count_lines<F: PlatformFont>(call: Call<3>) -> Result<napi_value>
where
    for<'a> &'a F: PlatformShaper<FontKey = ()>,
{
    let env = call.env;
    let [handle, width_val, limit_val] = call.args;
    let entry = unsafe { unwrap_prepared::<F>(env, handle)?.as_ref() };
    let max_width = raw_double(env, width_val)?;
    let max_lines = parse_max_lines(env, limit_val)?;
    let face = unsafe { entry.font_ptr.as_ref() };
    let count = entry.prepared.count_lines(&face, (), max_width, max_lines)?;
    value("create line count", |out| unsafe {
        napi_create_double(env, count as f64, out)
    })
}

/// `wrapNativeText(handle, maxWidth, lineHeight, maxLines)` ->
/// - Uniform vertical: `Int32Array` `[lineCount, start0, end0, flags0, ...]`
/// - Non-uniform vertical: `{ ranges: Int32Array, metrics: Float64Array, height: number }`
pub fn wrap_text<F: PlatformFont>(call: Call<4>) -> Result<napi_value>
where
    for<'a> &'a F: PlatformShaper<FontKey = ()>,
{
    let env = call.env;
    let [handle, width_val, height_val, limit_val] = call.args;
    let entry = unsafe { unwrap_prepared::<F>(env, handle)?.as_ref() };
    let max_width = raw_double(env, width_val)?;
    let line_height = number(env, height_val)?;
    let max_lines = parse_max_lines(env, limit_val)?;

    let out = TEXT_CACHE.with_borrow_mut(|cache| {
        let face = unsafe { entry.font_ptr.as_ref() };
        entry
            .prepared
            .wrap(&face, cache, (), max_width, line_height, max_lines)
    })?;

    if entry.prepared.uniform_vertical() {
        let count = 1 + out.lines.len() * 3;
        let bytes = count
            .checked_mul(size_of::<i32>())
            .ok_or("Wrapped line range buffer overflow.")?;
        return typed_array(env, TypedarrayType::int32_array, count, bytes, |dst| {
            let mut cursor = 0usize;
            dst[0..4].copy_from_slice(&(out.line_count as i32).to_ne_bytes());
            cursor += 4;
            for line in &out.lines {
                dst[cursor..cursor + 4].copy_from_slice(&(line.utf16_start as i32).to_ne_bytes());
                dst[cursor + 4..cursor + 8].copy_from_slice(&(line.utf16_end as i32).to_ne_bytes());
                dst[cursor + 8..cursor + 12].copy_from_slice(&(line.flags as i32).to_ne_bytes());
                cursor += 12;
            }
            Ok(())
        });
    }

    let range_count = out.lines.len() * 3;
    let range_bytes = range_count
        .checked_mul(size_of::<i32>())
        .ok_or("Wrapped line range buffer overflow.")?;
    let ranges = typed_array(
        env,
        TypedarrayType::int32_array,
        range_count,
        range_bytes,
        |dst| {
            let mut cursor = 0usize;
            for line in &out.lines {
                dst[cursor..cursor + 4].copy_from_slice(&(line.utf16_start as i32).to_ne_bytes());
                dst[cursor + 4..cursor + 8].copy_from_slice(&(line.utf16_end as i32).to_ne_bytes());
                dst[cursor + 8..cursor + 12].copy_from_slice(&(line.flags as i32).to_ne_bytes());
                cursor += 12;
            }
            Ok(())
        },
    )?;

    let metric_count = out.lines.len() * 5;
    let metric_bytes = metric_count
        .checked_mul(size_of::<f64>())
        .ok_or("Wrapped line metric buffer overflow.")?;
    let metrics = typed_array(
        env,
        TypedarrayType::float64_array,
        metric_count,
        metric_bytes,
        |dst| {
            let mut cursor = 0usize;
            for line in &out.lines {
                let m = line.box_metrics;
                for val in [m.y, m.height, m.baseline, m.ink_left, m.ink_right] {
                    dst[cursor..cursor + 8].copy_from_slice(&val.to_ne_bytes());
                    cursor += 8;
                }
            }
            Ok(())
        },
    )?;

    let result = Object::new(env)?;
    result.set(c"ranges", ranges)?;
    result.set(c"metrics", metrics)?;
    result.number(c"height", out.height)?;
    Ok(result.handle)
}

/// `wrapNativeTextInto(handle, maxWidth, lineHeight, maxLines, outRanges: Int32Array)` -> `number`
/// Zero-allocation fast path for uniform-vertical texts: writes `[lineCount, start0, end0, flags0, ...]`
/// into caller-owned `outRanges` and returns required i32 length (`1 + lineCount * 3`), or `-1` if non-uniform.
pub fn wrap_text_into<F: PlatformFont>(call: Call<5>) -> Result<napi_value>
where
    for<'a> &'a F: PlatformShaper<FontKey = ()>,
{
    let env = call.env;
    let [handle, width_val, height_val, limit_val, out_val] = call.args;
    let entry = unsafe { unwrap_prepared::<F>(env, handle)?.as_ref() };
    if !entry.prepared.uniform_vertical() {
        return value("create non-uniform marker", |out| unsafe {
            napi_create_int32(env, -1, out)
        });
    }
    let max_width = raw_double(env, width_val)?;
    let line_height = number(env, height_val)?;
    let max_lines = parse_max_lines(env, limit_val)?;
    let out_ranges = unsafe {
        typed_array_slice_mut::<i32>(env, out_val, TypedarrayType::int32_array, "outRanges")?
    };

    let out = TEXT_CACHE.with_borrow_mut(|cache| {
        let face = unsafe { entry.font_ptr.as_ref() };
        entry
            .prepared
            .wrap(&face, cache, (), max_width, line_height, max_lines)
    })?;

    let required = 1 + out.lines.len() * 3;
    if required <= out_ranges.len() {
        out_ranges[0] = out.line_count as i32;
        let mut idx = 1usize;
        for line in &out.lines {
            out_ranges[idx] = line.utf16_start as i32;
            out_ranges[idx + 1] = line.utf16_end as i32;
            out_ranges[idx + 2] = line.flags as i32;
            idx += 3;
        }
    }
    value("create required range length", |out| unsafe {
        napi_create_int32(env, required as i32, out)
    })
}

/// `wrapNativeEditorText(font, text, maxWidth)` -> `Int32Array` `[end0, hyphen0, end1, hyphen1, ...]`
pub fn wrap_editor<F: PlatformFont>(call: Call<3>) -> Result<napi_value>
where
    for<'a> &'a F: PlatformShaper<FontKey = ()>,
{
    let env = call.env;
    let [font_handle, text_val, width_val] = call.args;
    let font_ptr = F::unwrap_from_js(env, font_handle)?;
    let utf16 = wide_string(env, text_val)?;
    let max_width = raw_double(env, width_val)?;

    let breaks = TEXT_CACHE.with_borrow_mut(|cache| {
        let face = unsafe { font_ptr.as_ref() };
        wrap_editor_text(&face, cache, (), face.id(), &utf16, max_width)
    })?;

    let count = breaks.len() * 2;
    let bytes = count
        .checked_mul(size_of::<i32>())
        .ok_or("Editor break buffer overflow.")?;
    typed_array(env, TypedarrayType::int32_array, count, bytes, |dst| {
        let mut cursor = 0usize;
        for br in &breaks {
            dst[cursor..cursor + 4].copy_from_slice(&(br.end as i32).to_ne_bytes());
            dst[cursor + 4..cursor + 8].copy_from_slice(&i32::from(br.hyphen).to_ne_bytes());
            cursor += 8;
        }
        Ok(())
    })
}

struct NativeParagraph<F> {
    paragraph: RefCell<PreparedParagraph>,
    font_refs: Vec<napi_ref>,
    font_ptrs: Vec<NonNull<F>>,
}

unsafe extern "C" fn finalize_paragraph<F>(env: napi_env, data: *mut c_void, _: *mut c_void) {
    let boxed = unsafe { Box::from_raw(data.cast::<NativeParagraph<F>>()) };
    for font_ref in &boxed.font_refs {
        if !font_ref.is_null() {
            unsafe {
                napi_delete_reference(env, *font_ref);
            }
        }
    }
    drop(boxed);
}

fn unwrap_paragraph<F>(env: napi_env, handle: napi_value) -> Result<NonNull<NativeParagraph<F>>> {
    let mut tagged = false;
    check(
        unsafe { napi_check_object_type_tag(env, handle, &PARAGRAPH_TAG, &mut tagged) },
        "check native paragraph type",
    )?;
    if !tagged {
        return Err("Expected a native prepared paragraph handle.".into());
    }
    let mut data = null_mut();
    check(
        unsafe { napi_unwrap(env, handle, &mut data) },
        "unwrap native paragraph",
    )?;
    NonNull::new(data.cast::<NativeParagraph<F>>())
        .ok_or_else(|| "Native prepared paragraph handle is missing.".into())
}

fn parse_direction(env: napi_env, input: napi_value) -> Result<TextDirection> {
    match number(env, input)?.round() as i32 {
        1 => Ok(TextDirection::Ltr),
        2 => Ok(TextDirection::Rtl),
        _ => Ok(TextDirection::Auto),
    }
}

fn parse_overflow(env: napi_env, input: napi_value) -> Result<OverflowMode> {
    if number(env, input)? >= 1.0 {
        Ok(OverflowMode::Ellipsis)
    } else {
        Ok(OverflowMode::Clip)
    }
}

fn pack_paragraph_handle<F: PlatformFont>(
    env: napi_env,
    paragraph: PreparedParagraph,
    font_handles: Vec<napi_value>,
    font_ptrs: Vec<NonNull<F>>,
) -> Result<(napi_value, Option<napi_value>, bool)> {
    let has_bidi = paragraph.has_bidi();
    let normalized_js = if let Some(norm) = paragraph.normalized_text() {
        let len = isize::try_from(norm.len())?;
        Some(value("create normalized paragraph string", |out| unsafe {
            napi_create_string_utf16(env, norm.as_ptr(), len, out)
        })?)
    } else {
        None
    };

    let mut font_refs = Vec::with_capacity(font_handles.len());
    for fh in font_handles {
        let mut r = null_mut();
        if let Err(err) = check(
            unsafe { napi_create_reference(env, fh, 1, &mut r) },
            "pin paragraph font handle",
        ) {
            for prev in font_refs {
                unsafe { napi_delete_reference(env, prev) };
            }
            return Err(err);
        }
        font_refs.push(r);
    }

    let handle_obj = Object::new(env)?.handle;
    if let Err(err) = check(
        unsafe { napi_type_tag_object(env, handle_obj, &PARAGRAPH_TAG) },
        "tag native paragraph",
    ) {
        for r in font_refs {
            unsafe { napi_delete_reference(env, r) };
        }
        return Err(err);
    }

    let boxed = Box::into_raw(Box::new(NativeParagraph::<F> {
        paragraph: RefCell::new(paragraph),
        font_refs,
        font_ptrs,
    }));
    let status = unsafe {
        napi_wrap(
            env,
            handle_obj,
            boxed.cast(),
            Some(finalize_paragraph::<F>),
            null_mut(),
            null_mut(),
        )
    };
    if let Err(err) = check(status, "wrap native paragraph") {
        let recovered = unsafe { Box::from_raw(boxed) };
        for r in &recovered.font_refs {
            unsafe { napi_delete_reference(env, *r) };
        }
        drop(recovered);
        return Err(err);
    }
    Ok((handle_obj, normalized_js, has_bidi))
}

fn pack_paragraph_wrap_result(
    env: napi_env,
    out: &sunglint_text_core::ParagraphWrapOutput,
) -> Result<napi_value> {
    let lf_count = out.lines.len() * 6;
    let lf_bytes = lf_count
        .checked_mul(size_of::<f64>())
        .ok_or("Paragraph line float buffer overflow.")?;
    let line_floats = typed_array(env, TypedarrayType::float64_array, lf_count, lf_bytes, |dst| {
        let mut cursor = 0usize;
        for l in &out.lines {
            for val in [l.y, l.height, l.baseline, l.width, l.left, l.right] {
                dst[cursor..cursor + 8].copy_from_slice(&val.to_ne_bytes());
                cursor += 8;
            }
        }
        Ok(())
    })?;

    let li_count = out.lines.len() * 3;
    let li_bytes = li_count
        .checked_mul(size_of::<i32>())
        .ok_or("Paragraph line int buffer overflow.")?;
    let line_ints = typed_array(env, TypedarrayType::int32_array, li_count, li_bytes, |dst| {
        let mut cursor = 0usize;
        for l in &out.lines {
            for val in [i32::from(l.rtl), l.fragment_start as i32, l.fragment_count as i32] {
                dst[cursor..cursor + 4].copy_from_slice(&val.to_ne_bytes());
                cursor += 4;
            }
        }
        Ok(())
    })?;

    let fi_count = out.fragments.len() * 7;
    let fi_bytes = fi_count
        .checked_mul(size_of::<i32>())
        .ok_or("Paragraph fragment int buffer overflow.")?;
    let frag_ints = typed_array(env, TypedarrayType::int32_array, fi_count, fi_bytes, |dst| {
        let mut cursor = 0usize;
        for f in &out.fragments {
            for val in [
                i32::from(f.font_slot),
                f.run_index as i32,
                f.source_start as i32,
                f.source_end as i32,
                f.slice_start as i32,
                f.slice_end as i32,
                f.flags as i32,
            ] {
                dst[cursor..cursor + 4].copy_from_slice(&val.to_ne_bytes());
                cursor += 4;
            }
        }
        Ok(())
    })?;

    let ff_count = out.fragments.len() * 3;
    let ff_bytes = ff_count
        .checked_mul(size_of::<f64>())
        .ok_or("Paragraph fragment float buffer overflow.")?;
    let frag_floats = typed_array(env, TypedarrayType::float64_array, ff_count, ff_bytes, |dst| {
        let mut cursor = 0usize;
        for f in &out.fragments {
            for val in [f.x, f.advance, f.paint_offset] {
                dst[cursor..cursor + 8].copy_from_slice(&val.to_ne_bytes());
                cursor += 8;
            }
        }
        Ok(())
    })?;

    let result = Object::new(env)?;
    result.number(c"height", out.height)?;
    result.number(c"fitWidth", out.fit_width.unwrap_or(f64::NAN))?;
    result.set(c"lineFloats", line_floats)?;
    result.set(c"lineInts", line_ints)?;
    result.set(c"fragInts", frag_ints)?;
    result.set(c"fragFloats", frag_floats)?;
    Ok(result.handle)
}

/// Append a JS UTF-16 string directly into `dst` without allocating an intermediate `Vec<u16>`.
fn append_wide_string(env: napi_env, input: napi_value, dst: &mut Vec<u16>) -> Result<()> {
    let mut length = 0usize;
    check(
        unsafe { napi_get_value_string_utf16(env, input, null_mut(), 0, &mut length) },
        "read JS string length",
    )?;
    if length == 0 {
        return Ok(());
    }
    let start = dst.len();
    dst.resize(start + length + 1, 0);
    let mut written = 0usize;
    check(
        unsafe {
            napi_get_value_string_utf16(
                env,
                input,
                dst.as_mut_ptr().add(start),
                length + 1,
                &mut written,
            )
        },
        "read JS UTF-16 string",
    )?;
    dst.truncate(start + written);
    Ok(())
}

/// `prepareNativeParagraph(fonts, texts, fontSlots, letterSpacings, whiteSpace, direction, tabularNums)`
/// -> `{ handle, normalizedText?, hasBidi, idealWidth? }`
pub fn prepare_paragraph<F: PlatformFont>(call: Call<7>) -> Result<napi_value>
where
    for<'a> &'a F: PlatformShaper<FontKey = ()>,
{
    let env = call.env;
    let [
        fonts_arr,
        texts_arr,
        _slots_val,
        _spacings_val,
        ws_val,
        dir_val,
        tab_val,
    ] = call.args;

    let font_count = count(env, fonts_arr)? as usize;
    if font_count == 0 {
        return Err("Expected at least one native font for paragraph preparation.".into());
    }
    let mut font_ptrs = Vec::with_capacity(font_count);
    let mut font_ids = Vec::with_capacity(font_count);
    let mut font_handles = Vec::with_capacity(font_count);
    for i in 0..font_count {
        let fh = element(env, fonts_arr, i as u32)?;
        let ptr = F::unwrap_from_js(env, fh)?;
        let id = unsafe { ptr.as_ref().id() };
        font_handles.push(fh);
        font_ptrs.push(ptr);
        font_ids.push(id);
    }

    let run_count = count(env, texts_arr)? as usize;
    let slots = unsafe { call.array::<i32>(2, TypedarrayType::int32_array)? };
    let spacings = unsafe { call.array::<f64>(3, TypedarrayType::float64_array)? };
    if slots.len() < run_count || spacings.len() < run_count {
        return Err("Paragraph run metadata arrays shorter than run text count.".into());
    }

    let mut doc_utf16 = Vec::new();
    let mut doc_runs = Vec::with_capacity(run_count);
    for i in 0..run_count {
        let slot = usize::try_from(slots[i]).map_err(|_| "Invalid paragraph font slot.")?;
        if slot >= font_count {
            return Err("Paragraph font slot out of range.".into());
        }
        let start = doc_utf16.len() as u32;
        append_wide_string(env, element(env, texts_arr, i as u32)?, &mut doc_utf16)?;
        let end = doc_utf16.len() as u32;
        if end > start {
            doc_runs.push(DocRunSpan {
                run_index: i as u32,
                font_slot: slot as u16,
                letter_spacing: spacings[i],
                doc_start: start,
                doc_end: end,
            });
        }
    }

    let mode = parse_mode(env, ws_val)?;
    let direction = parse_direction(env, dir_val)?;
    let tabular_nums = boolean(env, tab_val)?;

    let paragraph = if font_count == 1 {
        let face = unsafe { font_ptrs[0].as_ref() };
        let shaper_fonts = [(&face, ())];
        TEXT_CACHE.with_borrow_mut(|cache| {
            PreparedParagraph::prepare_from_flat(
                &shaper_fonts,
                font_ids,
                Arc::from(doc_utf16),
                Arc::from(doc_runs),
                mode,
                direction,
                tabular_nums,
                cache,
            )
        })?
    } else {
        let face_refs: Vec<&F> = font_ptrs.iter().map(|p| unsafe { p.as_ref() }).collect();
        let shaper_fonts: Vec<(&&F, ())> = face_refs.iter().map(|f| (f, ())).collect();
        TEXT_CACHE.with_borrow_mut(|cache| {
            PreparedParagraph::prepare_from_flat(
                &shaper_fonts,
                font_ids,
                Arc::from(doc_utf16),
                Arc::from(doc_runs),
                mode,
                direction,
                tabular_nums,
                cache,
            )
        })?
    };

    let ideal_width = paragraph.known_ideal_width();
    let (handle_obj, normalized_js, has_bidi) =
        pack_paragraph_handle(env, paragraph, font_handles, font_ptrs)?;

    let bidi_js = value("create hasBidi boolean", |out| unsafe {
        napi_get_boolean(env, has_bidi, out)
    })?;
    let result = Object::new(env)?;
    result.set(c"handle", handle_obj)?;
    if let Some(norm) = normalized_js {
        result.set(c"normalizedText", norm)?;
    }
    result.set(c"hasBidi", bidi_js)?;
    if let Some(w) = ideal_width {
        result.number(c"idealWidth", w)?;
    }
    Ok(result.handle)
}

/// `prepareNativeParagraphFromEdit(prevHandle, prefixCut, prevSuffixCut, fonts, middleText, fontSlots, docStarts, docEnds, letterSpacings, whiteSpace, direction, tabularNums)`
/// -> `{ handle, hasBidi, reusedPrefixBlocks, middleBlocks, reusedSuffixBlocks, prevTotalBlocks, nextTotalBlocks }`
pub fn prepare_paragraph_from_edit<F: PlatformFont>(call: Call<12>) -> Result<napi_value>
where
    for<'a> &'a F: PlatformShaper<FontKey = ()>,
{
    let env = call.env;
    let [
        prev_handle,
        prefix_val,
        suffix_val,
        fonts_arr,
        middle_val,
        _slots_val,
        _starts_val,
        _ends_val,
        _spacings_val,
        ws_val,
        dir_val,
        tab_val,
    ] = call.args;

    let prev_entry = unsafe { unwrap_paragraph::<F>(env, prev_handle)?.as_ref() };
    let prefix_cut = number(env, prefix_val)?.max(0.0) as u32;
    let prev_suffix_cut = number(env, suffix_val)?.max(0.0) as u32;

    let font_count = count(env, fonts_arr)? as usize;
    if font_count == 0 {
        return Err("Expected at least one native font for paragraph preparation.".into());
    }
    let mut font_ptrs = Vec::with_capacity(font_count);
    let mut font_ids = Vec::with_capacity(font_count);
    let mut font_handles = Vec::with_capacity(font_count);
    for i in 0..font_count {
        let fh = element(env, fonts_arr, i as u32)?;
        let ptr = F::unwrap_from_js(env, fh)?;
        let id = unsafe { ptr.as_ref().id() };
        font_handles.push(fh);
        font_ptrs.push(ptr);
        font_ids.push(id);
    }

    let middle_utf16 = wide_string(env, middle_val)?;
    let slots = unsafe { call.array::<i32>(5, TypedarrayType::int32_array)? };
    let starts = unsafe { call.array::<i32>(6, TypedarrayType::int32_array)? };
    let ends = unsafe { call.array::<i32>(7, TypedarrayType::int32_array)? };
    let spacings = unsafe { call.array::<f64>(8, TypedarrayType::float64_array)? };
    let run_count = slots.len();
    if starts.len() < run_count || ends.len() < run_count || spacings.len() < run_count {
        return Err("Paragraph edit run metadata arrays length mismatch.".into());
    }
    let mut next_runs_meta = Vec::with_capacity(run_count);
    for i in 0..run_count {
        let slot = usize::try_from(slots[i]).map_err(|_| "Invalid paragraph font slot.")?;
        if slot >= font_count {
            return Err("Paragraph font slot out of range.".into());
        }
        next_runs_meta.push((
            i as u32,
            slot as u16,
            spacings[i],
            starts[i].max(0) as u32,
            ends[i].max(0) as u32,
        ));
    }

    let mode = parse_mode(env, ws_val)?;
    let direction = parse_direction(env, dir_val)?;
    let tabular_nums = boolean(env, tab_val)?;

    let face_refs: Vec<&F> = font_ptrs.iter().map(|p| unsafe { p.as_ref() }).collect();
    let shaper_fonts: Vec<(&&F, ())> = face_refs.iter().map(|f| (f, ())).collect();

    let (paragraph, reuse) = TEXT_CACHE.with_borrow_mut(|cache| {
        let prev_para = prev_entry.paragraph.borrow();
        PreparedParagraph::prepare_from_edit(
            &prev_para,
            prefix_cut,
            prev_suffix_cut,
            &middle_utf16,
            &next_runs_meta,
            &shaper_fonts,
            font_ids,
            mode,
            direction,
            tabular_nums,
            cache,
        )
    })?;

    let (handle_obj, normalized_js, has_bidi) =
        pack_paragraph_handle(env, paragraph, font_handles, font_ptrs)?;

    let bidi_js = value("create hasBidi boolean", |out| unsafe {
        napi_get_boolean(env, has_bidi, out)
    })?;
    let result = Object::new(env)?;
    result.set(c"handle", handle_obj)?;
    if let Some(norm) = normalized_js {
        result.set(c"normalizedText", norm)?;
    }
    result.set(c"hasBidi", bidi_js)?;
    result.number(c"reusedPrefixBlocks", f64::from(reuse.reused_prefix_blocks))?;
    result.number(c"middleBlocks", f64::from(reuse.middle_blocks))?;
    result.number(c"reusedSuffixBlocks", f64::from(reuse.reused_suffix_blocks))?;
    result.number(c"prevTotalBlocks", f64::from(reuse.prev_total_blocks))?;
    result.number(c"nextTotalBlocks", f64::from(reuse.next_total_blocks))?;
    Ok(result.handle)
}

/// `paragraphWidthAtMost(handle, limit)` -> `number`
pub fn paragraph_width_at_most<F: PlatformFont>(call: Call<2>) -> Result<napi_value>
where
    for<'a> &'a F: PlatformShaper<FontKey = ()>,
{
    let env = call.env;
    let [handle, limit_val] = call.args;
    let entry = unsafe { unwrap_paragraph::<F>(env, handle)?.as_ref() };
    let limit = raw_double(env, limit_val)?;
    let face_refs: Vec<&F> = entry.font_ptrs.iter().map(|p| unsafe { p.as_ref() }).collect();
    let shaper_fonts: Vec<(&&F, ())> = face_refs.iter().map(|f| (f, ())).collect();
    let width = TEXT_CACHE.with_borrow_mut(|cache| {
        entry
            .paragraph
            .borrow_mut()
            .width_at_most(&shaper_fonts, cache, limit)
    })?;
    value("create paragraph width", |out| unsafe {
        napi_create_double(env, width, out)
    })
}

/// `wrapNativeParagraph(handle, maxWidth, lineHeight, maxLines, overflow)`
/// -> `{ height, lineFloats, lineInts, fragInts, fragFloats }`
pub fn wrap_paragraph<F: PlatformFont>(call: Call<5>) -> Result<napi_value>
where
    for<'a> &'a F: PlatformShaper<FontKey = ()>,
{
    let env = call.env;
    let [handle, width_val, height_val, limit_val, overflow_val] = call.args;
    let entry = unsafe { unwrap_paragraph::<F>(env, handle)?.as_ref() };
    let max_width = raw_double(env, width_val)?;
    let line_height = number(env, height_val)?;
    let max_lines = parse_max_lines(env, limit_val)?;
    let overflow = parse_overflow(env, overflow_val)?;

    let out = if entry.font_ptrs.len() == 1 {
        let face = unsafe { entry.font_ptrs[0].as_ref() };
        let shaper_fonts = [(&face, ())];
        TEXT_CACHE.with_borrow_mut(|cache| {
            entry.paragraph.borrow_mut().wrap(
                &shaper_fonts,
                cache,
                max_width,
                line_height,
                max_lines,
                overflow,
            )
        })?
    } else {
        let face_refs: Vec<&F> = entry.font_ptrs.iter().map(|p| unsafe { p.as_ref() }).collect();
        let shaper_fonts: Vec<(&&F, ())> = face_refs.iter().map(|f| (f, ())).collect();
        TEXT_CACHE.with_borrow_mut(|cache| {
            entry.paragraph.borrow_mut().wrap(
                &shaper_fonts,
                cache,
                max_width,
                line_height,
                max_lines,
                overflow,
            )
        })?
    };
    pack_paragraph_wrap_result(env, &out)
}

/// `wrapNativeParagraphInto(handle, maxWidth, lineHeight, maxLines, overflow, outLineFloats, outLineInts, outFragInts, outFragFloats, outMeta)`
/// Zero-allocation fast path: writes directly into caller-owned scratch TypedArrays and returns `undefined`
/// (with `[height, fitWidth, lineCount, fragCount]` in `outMeta`). If scratch capacity is too small, records
/// required counts in `outMeta[2..4]` and returns a newly allocated `NativeParagraphWrapResult` object so the
/// caller never has to re-wrap.
pub fn wrap_paragraph_into<F: PlatformFont>(call: Call<10>) -> Result<napi_value>
where
    for<'a> &'a F: PlatformShaper<FontKey = ()>,
{
    let env = call.env;
    let [
        handle,
        width_val,
        height_val,
        limit_val,
        overflow_val,
        lf_val,
        li_val,
        fi_val,
        ff_val,
        meta_val,
    ] = call.args;
    let entry = unsafe { unwrap_paragraph::<F>(env, handle)?.as_ref() };
    let max_width = raw_double(env, width_val)?;
    let line_height = number(env, height_val)?;
    let max_lines = parse_max_lines(env, limit_val)?;
    let overflow = parse_overflow(env, overflow_val)?;

    let out_lf = unsafe {
        typed_array_slice_mut::<f64>(env, lf_val, TypedarrayType::float64_array, "outLineFloats")?
    };
    let out_li = unsafe {
        typed_array_slice_mut::<i32>(env, li_val, TypedarrayType::int32_array, "outLineInts")?
    };
    let out_fi = unsafe {
        typed_array_slice_mut::<i32>(env, fi_val, TypedarrayType::int32_array, "outFragInts")?
    };
    let out_ff = unsafe {
        typed_array_slice_mut::<f64>(env, ff_val, TypedarrayType::float64_array, "outFragFloats")?
    };
    let out_meta = unsafe {
        typed_array_slice_mut::<f64>(env, meta_val, TypedarrayType::float64_array, "outMeta")?
    };
    if out_meta.len() < 4 {
        return Err("outMeta requires at least 4 Float64 elements.".into());
    }

    let out = if entry.font_ptrs.len() == 1 {
        let face = unsafe { entry.font_ptrs[0].as_ref() };
        let shaper_fonts = [(&face, ())];
        TEXT_CACHE.with_borrow_mut(|cache| {
            entry.paragraph.borrow_mut().wrap(
                &shaper_fonts,
                cache,
                max_width,
                line_height,
                max_lines,
                overflow,
            )
        })?
    } else {
        let face_refs: Vec<&F> = entry.font_ptrs.iter().map(|p| unsafe { p.as_ref() }).collect();
        let shaper_fonts: Vec<(&&F, ())> = face_refs.iter().map(|f| (f, ())).collect();
        TEXT_CACHE.with_borrow_mut(|cache| {
            entry.paragraph.borrow_mut().wrap(
                &shaper_fonts,
                cache,
                max_width,
                line_height,
                max_lines,
                overflow,
            )
        })?
    };

    let line_count = out.lines.len();
    let frag_count = out.fragments.len();
    out_meta[0] = out.height;
    out_meta[1] = out.fit_width.unwrap_or(f64::NAN);
    out_meta[2] = line_count as f64;
    out_meta[3] = frag_count as f64;

    if line_count * 6 <= out_lf.len()
        && line_count * 3 <= out_li.len()
        && frag_count * 7 <= out_fi.len()
        && frag_count * 3 <= out_ff.len()
    {
        for (i, l) in out.lines.iter().enumerate() {
            let lf = i * 6;
            out_lf[lf] = l.y;
            out_lf[lf + 1] = l.height;
            out_lf[lf + 2] = l.baseline;
            out_lf[lf + 3] = l.width;
            out_lf[lf + 4] = l.left;
            out_lf[lf + 5] = l.right;
            let li = i * 3;
            out_li[li] = i32::from(l.rtl);
            out_li[li + 1] = l.fragment_start as i32;
            out_li[li + 2] = l.fragment_count as i32;
        }
        for (i, f) in out.fragments.iter().enumerate() {
            let fi = i * 7;
            out_fi[fi] = i32::from(f.font_slot);
            out_fi[fi + 1] = f.run_index as i32;
            out_fi[fi + 2] = f.source_start as i32;
            out_fi[fi + 3] = f.source_end as i32;
            out_fi[fi + 4] = f.slice_start as i32;
            out_fi[fi + 5] = f.slice_end as i32;
            out_fi[fi + 6] = f.flags as i32;
            let ff = i * 3;
            out_ff[ff] = f.x;
            out_ff[ff + 1] = f.advance;
            out_ff[ff + 2] = f.paint_offset;
        }
        return value("undefined", |out| unsafe { napi_get_undefined(env, out) });
    }
    pack_paragraph_wrap_result(env, &out)
}

/// `wrapNativeParagraphRange(handle, startBlock, endBlock, startY, maxWidth, lineHeight)`
/// -> `{ height, fitWidth, lineFloats, lineInts, fragInts, fragFloats }`
pub fn wrap_paragraph_range<F: PlatformFont>(call: Call<6>) -> Result<napi_value>
where
    for<'a> &'a F: PlatformShaper<FontKey = ()>,
{
    let env = call.env;
    let [handle, start_val, end_val, start_y_val, width_val, height_val] = call.args;
    let entry = unsafe { unwrap_paragraph::<F>(env, handle)?.as_ref() };
    let start_block = number(env, start_val)?.max(0.0) as usize;
    let end_block = number(env, end_val)?.max(0.0) as usize;
    let start_y = raw_double(env, start_y_val)?;
    let max_width = raw_double(env, width_val)?;
    let line_height = number(env, height_val)?;

    let face_refs: Vec<&F> = entry.font_ptrs.iter().map(|p| unsafe { p.as_ref() }).collect();
    let shaper_fonts: Vec<(&&F, ())> = face_refs.iter().map(|f| (f, ())).collect();

    let out = TEXT_CACHE.with_borrow_mut(|cache| {
        entry.paragraph.borrow_mut().wrap_block_range(
            start_block,
            end_block,
            start_y,
            &shaper_fonts,
            cache,
            max_width,
            line_height,
        )
    })?;
    pack_paragraph_wrap_result(env, &out)
}

// ─────────────────────────────────────────────────────────────────────────────
// Phase S1: Zero-Callback Rust Atlas Registry & Direct 12-Word Quad Emission
// ─────────────────────────────────────────────────────────────────────────────

unsafe fn typed_array_slice<'a, T>(
    env: napi_env,
    val: napi_value,
    expected: napi_typedarray_type,
    label: &str,
) -> Result<&'a [T]> {
    let mut ty = TypedarrayType::uint8_array;
    let mut len = 0usize;
    let mut data = null_mut();
    check(
        unsafe { napi_get_typedarray_info(env, val, &mut ty, &mut len, &mut data, null_mut(), null_mut()) },
        label,
    )?;
    if ty != expected {
        return Err(format!("Unexpected TypedArray type for {label}.").into());
    }
    if len == 0 {
        return Ok(&[]);
    }
    if data.is_null() {
        return Err(format!("Null TypedArray backing pointer for {label}.").into());
    }
    Ok(unsafe { std::slice::from_raw_parts(data.cast::<T>(), len) })
}

unsafe fn typed_array_slice_mut<'a, T>(
    env: napi_env,
    val: napi_value,
    expected: napi_typedarray_type,
    label: &str,
) -> Result<&'a mut [T]> {
    let mut ty = TypedarrayType::uint8_array;
    let mut len = 0usize;
    let mut data = null_mut();
    check(
        unsafe { napi_get_typedarray_info(env, val, &mut ty, &mut len, &mut data, null_mut(), null_mut()) },
        label,
    )?;
    if ty != expected {
        return Err(format!("Unexpected TypedArray type for {label}.").into());
    }
    if len == 0 {
        return Ok(&mut []);
    }
    if data.is_null() {
        return Err(format!("Null TypedArray backing pointer for {label}.").into());
    }
    Ok(unsafe { std::slice::from_raw_parts_mut(data.cast::<T>(), len) })
}

/// `registerAtlasGlyphs(font, scale, revision, intFields: Uint32Array, floatFields: Float32Array, count: number, owner)`
///
/// Stride per glyph:
/// - `intFields` (7 u32): `[face, glyphId, phase, status (0=Empty,1=Oversize,2=Ready), pageId, textureId, kindWord]`
/// - `floatFields` (8 f32): `[u0, v0, u1, v1, leftPx, topPx, widthPx, heightPx]`
pub fn register_atlas_glyphs<F: PlatformFont>(call: Call<7>) -> Result<napi_value> {
    let env = call.env;
    let [
        font_val,
        scale_val,
        rev_val,
        ints_val,
        floats_val,
        count_val,
        owner,
    ] = call.args;
    let font_ptr = F::unwrap_from_js(env, font_val)?;
    let font_id = unsafe { font_ptr.as_ref().id() };
    let scale = raw_double(env, scale_val)?;
    if !scale.is_finite() || scale <= 0.0 {
        return Err("Expected a positive finite atlas scale.".into());
    }
    let revision = raw_double(env, rev_val)?.max(0.0) as u32;
    let n = raw_double(env, count_val)?.max(0.0) as usize;
    let ints: &[u32] = unsafe { typed_array_slice(env, ints_val, TypedarrayType::uint32_array, "registerAtlasGlyphs.intFields") }?;
    let floats: &[f32] = unsafe { typed_array_slice(env, floats_val, TypedarrayType::float32_array, "registerAtlasGlyphs.floatFields") }?;
    if ints.len() / 7 < n || floats.len() / 8 < n {
        return Err("registerAtlasGlyphs input buffers smaller than count.".into());
    }

    let slot = registry(env, owner)?;
    {
        let mut registry = unsafe { slot.as_ref() }.borrow_mut();
        for i in 0..n {
            let ib = i * 7;
            let fb = i * 8;
            let face = ints[ib];
            let glyph_id = ints[ib + 1];
            let phase = ints[ib + 2];
            let status = ints[ib + 3];
            let slot = match status {
                0 => AtlasGlyphSlot::Empty,
                1 => AtlasGlyphSlot::Oversize,
                _ => AtlasGlyphSlot::Ready {
                    page_id: ints[ib + 4],
                    texture_id: ints[ib + 5],
                    kind_word: ints[ib + 6],
                    u0: floats[fb],
                    v0: floats[fb + 1],
                    u1: floats[fb + 2],
                    v1: floats[fb + 3],
                    left: floats[fb + 4],
                    top: floats[fb + 5],
                    w_scaled: f64::from(floats[fb + 6]) / scale,
                    h_scaled: f64::from(floats[fb + 7]) / scale,
                },
            };
            registry.register_slot(font_id, face, glyph_id, phase, scale, revision, slot);
        }
    }

    value("registerAtlasGlyphs undefined", |out| unsafe {
        napi_get_undefined(env, out)
    })
}

/// `unregisterAtlasPage(pageId: number, owner)` -> removed count
pub fn unregister_atlas_page(call: Call<2>) -> Result<napi_value> {
    let env = call.env;
    let [page_val, owner] = call.args;
    let page_id = raw_double(env, page_val)?.max(0.0) as u32;
    let removed = match ATLAS.get(env, owner)? {
        Some(slot) => unsafe { slot.as_ref() }
            .borrow_mut()
            .unregister_page(page_id),
        None => 0,
    };
    value("unregisterAtlasPage count", |out| unsafe {
        napi_create_double(env, removed as f64, out)
    })
}

/// `clearAtlasGlyphs(owner)` -> void
pub fn clear_atlas_glyphs(call: Call<1>) -> Result<napi_value> {
    let env = call.env;
    if let Some(slot) = ATLAS.get(env, call.args[0])? {
        unsafe { slot.as_ref() }.borrow_mut().clear();
    }
    value("clearAtlasGlyphs undefined", |out| unsafe {
        napi_get_undefined(env, out)
    })
}

/// `emitPreparedTextLines(handle, ranges, params, outWords, outLineMeta, outPageRuns, outMissing, outStatus, owner)`
///
/// `params: Float64Array` (8): `[startLine, endLine, rowHeight, baselineOffset, originX, scale, tintU32, revision]`
/// `outStatus: Int32Array` (3):
///   `[0]`: `0=Ok`, `1=MissingRasters`, `2=BufferTooSmall`, `3=Fallback`
///   `[1]`: `glyphCount` | `missingCount` | `neededGlyphs` | `0`
///   `[2]`: `pageRunCount` | `0`
pub fn emit_prepared_text_lines<F: PlatformFont>(call: Call<9>) -> Result<napi_value>
where
    for<'a> &'a F: PlatformShaper<FontKey = ()>,
{
    let env = call.env;
    let [
        handle_val,
        ranges_val,
        params_val,
        out_words_val,
        out_meta_val,
        out_pages_val,
        out_missing_val,
        out_status_val,
        owner,
    ] = call.args;

    let entry = unsafe { unwrap_prepared::<F>(env, handle_val)?.as_ref() };
    let ranges: &[i32] = unsafe { typed_array_slice(env, ranges_val, TypedarrayType::int32_array, "emitPreparedTextLines.ranges") }?;
    let params_arr: &[f64] = unsafe { typed_array_slice(env, params_val, TypedarrayType::float64_array, "emitPreparedTextLines.params") }?;
    if params_arr.len() < 8 {
        return Err("emitPreparedTextLines requires 8 params.".into());
    }
    let out_words: &mut [u32] = unsafe { typed_array_slice_mut(env, out_words_val, TypedarrayType::uint32_array, "emitPreparedTextLines.outWords") }?;
    let out_meta: &mut [f64] = unsafe { typed_array_slice_mut(env, out_meta_val, TypedarrayType::float64_array, "emitPreparedTextLines.outLineMeta") }?;
    let out_pages: &mut [u32] = unsafe { typed_array_slice_mut(env, out_pages_val, TypedarrayType::uint32_array, "emitPreparedTextLines.outPageRuns") }?;
    let out_missing: &mut [u32] = unsafe { typed_array_slice_mut(env, out_missing_val, TypedarrayType::uint32_array, "emitPreparedTextLines.outMissing") }?;
    let out_status: &mut [i32] = unsafe { typed_array_slice_mut(env, out_status_val, TypedarrayType::int32_array, "emitPreparedTextLines.outStatus") }?;
    if out_status.len() < 3 {
        return Err("emitPreparedTextLines requires outStatus length >= 3.".into());
    }

    let params = EmitPreparedParams {
        start_line: params_arr[0].max(0.0) as usize,
        end_line: params_arr[1].max(0.0) as usize,
        row_height: params_arr[2],
        baseline_offset: params_arr[3],
        origin_x: params_arr[4],
        scale: params_arr[5],
        tint: params_arr[6].max(0.0) as u32,
        revision: params_arr[7].max(0.0) as u32,
    };

    let face = unsafe { entry.font_ptr.as_ref() };
    let slot = registry(env, owner)?;
    let mut registry = unsafe { slot.as_ref() }.borrow_mut();
    let outcome = TEXT_CACHE.with_borrow_mut(|text_cache| {
        WORD_CACHE.with_borrow_mut(|word_cache| {
            emit_prepared_lines(
                &face,
                text_cache,
                word_cache,
                &mut registry,
                &entry.prepared,
                (),
                ranges,
                &params,
                out_words,
                out_meta,
                out_pages,
                out_missing,
            )
        })
    })?;

    match outcome {
        EmitOutcome::Ok {
            glyph_count,
            page_run_count,
        } => {
            out_status[0] = 0;
            out_status[1] = glyph_count as i32;
            out_status[2] = page_run_count as i32;
        }
        EmitOutcome::MissingRasters { missing_count } => {
            out_status[0] = 1;
            out_status[1] = missing_count as i32;
            out_status[2] = 0;
        }
        EmitOutcome::BufferTooSmall { needed_glyphs } => {
            out_status[0] = 2;
            out_status[1] = needed_glyphs as i32;
            out_status[2] = 0;
        }
        EmitOutcome::Fallback => {
            out_status[0] = 3;
            out_status[1] = 0;
            out_status[2] = 0;
        }
    }

    value("emitPreparedTextLines status", |out| unsafe {
        napi_create_int32(env, out_status[0], out)
    })
}
