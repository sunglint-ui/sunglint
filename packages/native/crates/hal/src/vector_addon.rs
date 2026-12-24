use napi_sys::*;

use crate::node_api::{Call, check, typed_array, value};

pub(crate) unsafe extern "C" fn tessellate_contours(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    Call::<3>::dispatch(env, info, |call| {
        let coordinates = unsafe { call.array::<f64>(0, TypedarrayType::float64_array)? };
        let ends = unsafe { call.array::<u32>(1, TypedarrayType::uint32_array)? };
        let mut even_odd = false;
        check(
            unsafe { napi_get_value_bool(env, call.args[2], &mut even_odd) },
            "read vector fill rule",
        )?;
        let mesh = sunglint_vector::tessellate_contours(coordinates, ends, even_odd)?;
        let positions = bytemuck::cast_slice(&mesh.points);
        let points = typed_array(
            env,
            TypedarrayType::float64_array,
            mesh.points.len() * 2,
            positions.len(),
            |out| {
                out.copy_from_slice(positions);
                Ok(())
            },
        )?;
        let bytes = bytemuck::cast_slice(&mesh.indices);
        let indices = typed_array(
            env,
            TypedarrayType::uint32_array,
            mesh.indices.len(),
            bytes.len(),
            |out| {
                out.copy_from_slice(bytes);
                Ok(())
            },
        )?;
        let object = value("create vector mesh", |out| unsafe {
            napi_create_object(env, out)
        })?;
        unsafe {
            check(
                napi_set_named_property(env, object, c"points".as_ptr(), points),
                "set vector mesh points",
            )?;
            check(
                napi_set_named_property(env, object, c"indices".as_ptr(), indices),
                "set vector mesh indices",
            )?;
        }
        Ok(object)
    })
}
