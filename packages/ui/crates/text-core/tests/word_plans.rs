use sunglint_text_core::{PlatformShaper, PositionedGlyph, RunMetrics, ShapedRun, WordGlyphCache};
use std::cell::Cell;

struct Face {
    fault: &'static str,
    calls: Cell<usize>,
}

fn utf16(s: &str) -> Vec<u16> {
    s.encode_utf16().collect()
}

impl PlatformShaper for Face {
    type FontKey = ();

    fn font_metrics(&self, _: ()) -> (f64, f64) {
        (10.0, 3.0)
    }

    fn shape_run(
        &self,
        _: (),
        text: &[u16],
        rtl: bool,
        kerning: bool,
        ink: bool,
        glyphs: bool,
    ) -> Result<ShapedRun, String> {
        assert!(!rtl && kerning && !ink && glyphs);
        self.calls.set(self.calls.get() + 1);
        let mut out = Vec::new();
        let mut x = 0.;
        let mut i = 0;
        while i < text.len() {
            if i > 0 {
                x += match (text[i - 1], text[i]) {
                    (32, 111) => -0.25,
                    (101, 32) => -0.125,
                    _ => 0.,
                };
            }
            let ligature = text[i..].starts_with(&[102, 105]);
            out.push(PositionedGlyph {
                face: 0,
                glyph_id: if ligature { 500 } else { text[i] as u32 },
                x,
                y: 0.,
                utf16_index: i as u32,
            });
            x += if ligature {
                9.
            } else if text[i] == 32 {
                3.5
            } else {
                5.
            };
            i += if ligature { 2 } else { 1 };
        }
        match (String::from_utf16(text).unwrap().as_str(), self.fault) {
            (" ", "space width") => x = 0.,
            (" ", "space origin") => out[0].x = 0.5,
            (" ", "space source") => out[0].utf16_index = 1,
            (" ", "space count") => out.push(out[0]),
            ("A V T W Y f i a ", "probe") => out[2].glyph_id = 777,
            (" office ", "count") => {
                out.pop();
            }
            (" office ", "face") => out[2].face += 1,
            (" office ", "identity") => out[2].glyph_id += 1,
            (" office ", "x") => out[2].x += 0.25,
            (" office ", "y") => out[2].y += 0.5,
            (" office ", "source") => out[2].utf16_index += 1,
            (" office ", "width") => x += 0.5,
            _ => {}
        }
        Ok(ShapedRun {
            metrics: RunMetrics {
                width: x,
                ..Default::default()
            },
            has_ink: false,
            glyphs: Some(out.into()),
        })
    }

    fn caret_advances(&self, _: (), _: &[u16], _: bool) -> Result<Vec<f64>, String> {
        unreachable!()
    }
}

#[test]
fn direct_and_exported_plans_share_one_verified_shape_in_either_order() {
    let inputs = [utf16("office"), utf16("alpha"), utf16("office")];
    for direct_first in [false, true] {
        let mut cache = WordGlyphCache::default();
        let face = Face {
            fault: "",
            calls: Cell::new(0),
        };
        if direct_first {
            assert!(cache.compose_line(&face, (), 1, &utf16("alpha office"), &mut Vec::new()));
        }
        let before = face.calls.get();
        let plans = cache.prepare_words(&face, (), 1, &inputs).unwrap();
        assert!(plans.iter().all(Option::is_some));
        assert!(std::sync::Arc::ptr_eq(
            plans[0].as_ref().unwrap(),
            plans[2].as_ref().unwrap()
        ));
        assert_eq!(face.calls.get() == before, direct_first);
        let warmed = face.calls.get();
        for text in [
            "office alpha",
            "alpha office ",
            "office office ",
            "alpha alpha",
        ] {
            let mut actual = Vec::new();
            let source = utf16(text);
            assert!(cache.compose_line(&face, (), 1, &source, &mut actual));
            let independent = Face {
                fault: "",
                calls: Cell::new(0),
            };
            let oracle = independent
                .shape_run((), &source, false, true, false, true)
                .unwrap();
            assert_eq!(actual.as_slice(), oracle.glyphs.unwrap().as_ref());
        }
        assert_eq!(face.calls.get(), warmed);
        cache.clear();
        assert!(cache.prepare_words(&face, (), 1, &inputs).is_some());
        assert!(face.calls.get() > warmed);
    }
}

#[test]
fn a_failed_proof_rejects_the_smallest_scope_without_publishing_a_prefix() {
    for fault in [
        "space width",
        "space origin",
        "space count",
        "space source",
        "probe",
        "count",
        "face",
        "identity",
        "x",
        "y",
        "source",
        "width",
    ] {
        let face = Face {
            fault,
            calls: Cell::new(0),
        };
        let mut cache = WordGlyphCache::default();
        let inputs = [
            utf16("alpha"),
            utf16("office"),
            utf16("alpha alpha"),
            utf16("é"),
        ];
        let result = cache.prepare_words(&face, (), 1, &inputs);
        if matches!(
            fault,
            "space width" | "space origin" | "space count" | "space source" | "probe"
        ) {
            assert!(result.is_none(), "{fault}");
        } else {
            let plans = result.unwrap();
            assert!(
                plans[0].is_some() && plans[1..].iter().all(Option::is_none),
                "{fault}"
            );
        }
        let mut out = Vec::new();
        let calls = face.calls.get();
        assert!(
            !cache.compose_line(&face, (), 1, &utf16("alpha office"), &mut out),
            "{fault}"
        );
        assert!(out.is_empty(), "{fault}");
        assert_eq!(face.calls.get(), calls, "{fault}");
    }
}
