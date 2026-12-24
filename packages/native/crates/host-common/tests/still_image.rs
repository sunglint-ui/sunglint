//! Random images written by independent encoders must decode to the pixels that went in.

use sunglint_host_common::still_image::{Bitmap, Error, Format, decode};

type Rgba = [u8; 4];
const NO_LIMIT: u32 = 16384;
const CASES: u64 = 300;

struct Random(u64);

impl Random {
    fn next(&mut self) -> u32 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 >> 16) as u32
    }
    fn below(&mut self, end: u32) -> u32 {
        self.next() % end
    }
    fn byte(&mut self) -> u8 {
        self.next() as u8
    }
    fn coin(&mut self) -> bool {
        self.next() & 1 == 1
    }
}

/// Mixes runs, small steps and noise, so every kind of packet appears.
fn image(random: &mut Random) -> Bitmap {
    let (width, height) = (1 + random.below(24), 1 + random.below(24));
    let mut pixel = [random.byte(), random.byte(), random.byte(), 255];
    let pixels = (0..width * height)
        .map(|_| {
            match random.below(8) {
                0 => pixel = [random.byte(), random.byte(), random.byte(), random.byte() | 1],
                1 => pixel = [random.byte(), random.byte(), random.byte(), pixel[3]],
                2 | 3 => {
                    let step = random.below(48) as u8;
                    for channel in &mut pixel[..3] {
                        *channel = channel.wrapping_add(step).wrapping_add(random.below(4) as u8);
                    }
                }
                _ => {}
            }
            pixel
        })
        .collect();
    Bitmap { width, height, pixels }
}

fn cases(check: impl Fn(&mut Random, Bitmap)) {
    for seed in 1..=CASES {
        let mut random = Random(seed.wrapping_mul(0x9e37_79b9_7f4a_7c15));
        let source = image(&mut random);
        check(&mut random, source);
    }
}

fn map(source: &Bitmap, change: impl Fn(Rgba) -> Rgba) -> Bitmap {
    Bitmap { pixels: source.pixels.iter().copied().map(change).collect(), ..*source }
}

fn opaque([r, g, b, _]: Rgba) -> Rgba {
    [r, g, b, 255]
}

fn grey([r, ..]: Rgba) -> Rgba {
    [r, r, r, 255]
}

/// `value / max` as a byte, rounded.
fn widen(value: u32, max: u32) -> u8 {
    (f64::from(value) * 255.0 / f64::from(max)).round() as u8
}

fn qoi(source: &Bitmap, channels: u8) -> Vec<u8> {
    let mut out = b"qoif".to_vec();
    out.extend(source.width.to_be_bytes());
    out.extend(source.height.to_be_bytes());
    out.extend([channels, 0]);
    let (mut seen, mut last, mut run) = ([[0_u8; 4]; 64], [0, 0, 0, 255], 0_u8);
    for (index, &pixel) in source.pixels.iter().enumerate() {
        let pixel = if channels == 3 { opaque(pixel) } else { pixel };
        if pixel == last {
            run += 1;
            if run == 62 || index + 1 == source.pixels.len() {
                out.push(0xc0 | (run - 1));
                run = 0;
            }
            continue;
        }
        if run > 0 {
            out.push(0xc0 | (run - 1));
            run = 0;
        }
        let [r, g, b, a] = pixel;
        let slot = (usize::from(r) * 3 + usize::from(g) * 5 + usize::from(b) * 7 + usize::from(a) * 11) % 64;
        let delta = |channel: usize| i32::from(pixel[channel].wrapping_sub(last[channel]) as i8);
        let (dr, dg, db) = (delta(0), delta(1), delta(2));
        if seen[slot] == pixel {
            out.push(slot as u8);
        } else if a != last[3] {
            out.extend([0xff, r, g, b, a]);
        } else if [dr, dg, db].iter().all(|delta| (-2..2).contains(delta)) {
            out.push((0x40 | (dr + 2) << 4 | (dg + 2) << 2 | (db + 2)) as u8);
        } else if (-32..32).contains(&dg) && (-8..8).contains(&(dr - dg)) && (-8..8).contains(&(db - dg)) {
            out.extend([(0x80 | (dg + 32)) as u8, ((dr - dg + 8) << 4 | (db - dg + 8)) as u8]);
        } else {
            out.extend([0xfe, r, g, b]);
        }
        seen[slot] = pixel;
        last = pixel;
    }
    out.extend([0, 0, 0, 0, 0, 0, 0, 1]);
    out
}

struct Tga {
    kind: u8,
    depth: u8,
    alpha_bits: u8,
    right_to_left: bool,
    top_first: bool,
    /// Colour map entries in file order, and the index of the first one.
    map: Vec<Vec<u8>>,
    first: u16,
}

fn tga(random: &mut Random, source: &Bitmap, spec: &Tga, packed: bool, value: impl Fn(usize) -> Vec<u8>) -> Vec<u8> {
    let note = random.below(9) as u8;
    let mut out = vec![note, u8::from(!spec.map.is_empty()), spec.kind | if packed { 8 } else { 0 }];
    out.extend(spec.first.to_le_bytes());
    out.extend((spec.map.len() as u16).to_le_bytes());
    out.push(spec.map.first().map_or(0, |entry| entry.len() as u8 * 8));
    out.extend([0; 4]);
    out.extend((source.width as u16).to_le_bytes());
    out.extend((source.height as u16).to_le_bytes());
    out.push(spec.depth);
    out.push(spec.alpha_bits | u8::from(spec.right_to_left) << 4 | u8::from(spec.top_first) << 5);
    out.extend((0..note).map(|_| 0xa5));
    out.extend(spec.map.iter().flatten());
    let (width, height) = (source.width as usize, source.height as usize);
    let stored: Vec<Vec<u8>> = (0..width * height)
        .map(|index| {
            let (x, y) = (index % width, index / width);
            let x = if spec.right_to_left { width - 1 - x } else { x };
            value((if spec.top_first { y } else { height - 1 - y }) * width + x)
        })
        .collect();
    if !packed {
        out.extend(stored.iter().flatten());
        return out;
    }
    let mut rest = &stored[..];
    while let Some(head) = rest.first() {
        let same = rest.iter().take_while(|pixel| *pixel == head).count().min(128);
        if same > 1 {
            out.push(0x80 | (same - 1) as u8);
            out.extend(head);
            rest = &rest[same..];
        } else {
            let length = (1 + random.below(6) as usize).min(rest.len());
            out.push((length - 1) as u8);
            out.extend(rest[..length].iter().flatten());
            rest = &rest[length..];
        }
    }
    out
}

/// Pack samples of up to eight bits, starting each row on a byte.
fn pack(values: &[u8], per_row: usize, bits: usize) -> Vec<u8> {
    values
        .chunks(per_row)
        .flat_map(|row| {
            let mut out = vec![0_u8; (row.len() * bits).div_ceil(8)];
            for (index, value) in row.iter().enumerate() {
                for bit in 0..bits {
                    if value >> (bits - 1 - bit) & 1 == 1 {
                        out[(index * bits + bit) / 8] |= 0x80 >> ((index * bits + bit) % 8);
                    }
                }
            }
            out
        })
        .collect()
}

fn flat<const N: usize>(source: &Bitmap, pick: impl Fn(Rgba) -> [u8; N]) -> Vec<u8> {
    source.pixels.iter().flat_map(|&pixel| pick(pixel)).collect()
}

#[test]
fn qoi_round_trips() {
    cases(|_, source| {
        assert_eq!(decode(Format::Qoi, &qoi(&source, 4), NO_LIMIT).unwrap(), source);
        assert_eq!(decode(Format::Qoi, &qoi(&source, 3), NO_LIMIT).unwrap(), map(&source, opaque));
    });
}

#[test]
fn tga_round_trips_from_every_origin() {
    cases(|random, source| {
        let mut spec = |kind, depth, alpha_bits| Tga {
            kind,
            depth,
            alpha_bits,
            right_to_left: random.coin(),
            top_first: random.coin(),
            map: Vec::new(),
            first: 0,
        };
        let (deep, true_color, high, grey_only, grey_alpha) =
            (spec(2, 32, 8), spec(2, 24, 0), spec(2, 16, 0), spec(3, 8, 0), spec(3, 16, 8));
        let mut mapped = spec(1, 8, 0);
        mapped.first = random.below(4) as u16;
        mapped.map = (0..200).map(|_| vec![random.byte(), random.byte(), random.byte()]).collect();
        let bgr = |[r, g, b, _]: Rgba| vec![b, g, r];
        let index = |[r, ..]: Rgba| r % 200;
        let five = |value: u8| u16::from(value >> 3);
        for packed in [false, true] {
            let at = |index: usize| source.pixels[index];
            let mut check = |spec: &Tga, value: &dyn Fn(usize) -> Vec<u8>, expected: Bitmap| {
                let bytes = tga(random, &source, spec, packed, value);
                assert_eq!(decode(Format::Tga, &bytes, NO_LIMIT).unwrap(), expected, "type {}", spec.kind);
            };
            check(&deep, &|i| [bgr(at(i)), vec![at(i)[3]]].concat(), source.clone());
            check(&true_color, &|i| bgr(at(i)), map(&source, opaque));
            check(
                &high,
                &|i| (five(at(i)[0]) << 10 | five(at(i)[1]) << 5 | five(at(i)[2])).to_le_bytes().to_vec(),
                map(&source, |[r, g, b, _]| [r, g, b, 0].map(|value| widen(u32::from(value >> 3), 31)).pipe(opaque)),
            );
            check(&grey_only, &|i| vec![at(i)[0]], map(&source, grey));
            check(&grey_alpha, &|i| vec![at(i)[0], at(i)[3]], map(&source, |[r, _, _, a]| [r, r, r, a]));
            check(
                &mapped,
                &|i| vec![index(at(i)) + mapped.first as u8],
                map(&source, |pixel| {
                    let entry = &mapped.map[usize::from(index(pixel))];
                    [entry[2], entry[1], entry[0], 255]
                }),
            );
        }
    });
}

trait Pipe: Sized {
    fn pipe<T>(self, next: impl FnOnce(Self) -> T) -> T {
        next(self)
    }
}
impl Pipe for Rgba {}

#[test]
fn an_unused_tga_alpha_channel_is_opaque() {
    let source = Bitmap { width: 2, height: 1, pixels: vec![[1, 2, 3, 255], [4, 5, 6, 255]] };
    let spec =
        Tga { kind: 2, depth: 32, alpha_bits: 8, right_to_left: false, top_first: true, map: Vec::new(), first: 0 };
    let bytes = tga(&mut Random(1), &source, &spec, false, |i| {
        let [r, g, b, _] = source.pixels[i];
        vec![b, g, r, 0]
    });
    assert_eq!(decode(Format::Tga, &bytes, NO_LIMIT).unwrap(), source);
}

#[test]
fn netpbm_round_trips() {
    cases(|random, source| {
        let Bitmap { width, height, .. } = source;
        let check = |bytes: Vec<u8>, expected: Bitmap| {
            assert_eq!(decode(Format::Pnm, &bytes, NO_LIMIT).unwrap(), expected);
        };
        let plain = |values: &[u8]| values.iter().map(|value| format!("{value}\n")).collect::<String>();
        let head = |kind: char, max: &str| format!("P{kind} # note\n#another\n{width}\t{height}\n{max}");
        let rgb = flat(&source, |[r, g, b, _]| [r, g, b]);
        let greys = flat(&source, |[r, ..]| [r]);
        let bits: Vec<u8> = greys.iter().map(|value| value & 1).collect();
        let black_and_white = map(&source, |[r, ..]| if r & 1 == 1 { [0, 0, 0, 255] } else { [255; 4] });

        check([head('6', "255\n").as_bytes(), &rgb].concat(), map(&source, opaque));
        check([head('5', "255\n").as_bytes(), &greys].concat(), map(&source, grey));
        check((head('3', "255\n") + &plain(&rgb)).into_bytes(), map(&source, opaque));
        check((head('2', "255\n") + &plain(&greys)).into_bytes(), map(&source, grey));
        check([head('4', "").as_bytes(), &pack(&bits, width as usize, 1)].concat(), black_and_white.clone());
        let digits: String = bits.iter().map(|bit| char::from(b'0' + bit)).collect();
        check((head('1', "") + &digits).into_bytes(), black_and_white);

        let max = 1 + random.below(65535);
        let value = |value: u8| u32::from(value) * 251 % (max + 1);
        let raw: Vec<u8> = greys
            .iter()
            .flat_map(|&grey| if max < 256 { vec![value(grey) as u8] } else { (value(grey) as u16).to_be_bytes().to_vec() })
            .collect();
        check([head('5', &format!("{max}\n")).as_bytes(), &raw].concat(), map(&source, |[r, ..]| {
            let shown = widen(value(r), max);
            [shown, shown, shown, 255]
        }));

        let pam = |depth: u32, data: Vec<u8>| {
            let head = format!("P7\n# note\nWIDTH {width}\nHEIGHT {height}\nDEPTH {depth}\nMAXVAL 255\nTUPLTYPE X\nENDHDR\n");
            [head.into_bytes(), data].concat()
        };
        check(pam(4, flat(&source, |pixel| pixel)), source.clone());
        check(pam(2, flat(&source, |[r, _, _, a]| [r, a])), map(&source, |[r, _, _, a]| [r, r, r, a]));
    });
}

#[test]
fn shrinking_averages_the_covered_area() {
    cases(|random, source| {
        let limit = 1 + random.below(24);
        let shown = decode(Format::Qoi, &qoi(&source, 4), limit).unwrap();
        assert!(shown.width.max(shown.height) <= limit);
        assert_eq!(shown.pixels.len(), (shown.width * shown.height) as usize);
        if source.width.max(source.height) <= limit {
            assert_eq!(shown, source);
        }

        let color = source.pixels[0];
        let solid = decode(Format::Qoi, &qoi(&map(&source, |_| color), 4), limit).unwrap();
        assert!(solid.pixels.iter().all(|&pixel| pixel == color), "a solid image keeps its colour");

        // Hidden colour must not bleed out of transparent pixels.
        let hidden = map(&source, |[r, g, b, _]| if r & 1 == 1 { [r, g, b, 0] } else { [10, 20, 30, 255] });
        let shown = decode(Format::Qoi, &qoi(&hidden, 4), limit).unwrap();
        if source.width.max(source.height) > limit {
            assert!(shown.pixels.iter().all(|pixel| pixel[3] == 0 || pixel[..3] == [10, 20, 30]));
        }
    });
    // Two by two pixels become their mean.
    let source = Bitmap { width: 2, height: 2, pixels: vec![[0, 0, 0, 255], [100; 4], [0; 4], [200, 0, 0, 255]] };
    let mean = decode(Format::Qoi, &qoi(&source, 4), 1).unwrap().pixels[0];
    let alpha = [255.0, 100.0, 0.0, 255.0_f64];
    let total: f64 = alpha.iter().sum();
    assert_eq!(mean, [((100.0 * 100.0 + 200.0 * 255.0) / total).round() as u8, 16, 16, (total / 4.0).round() as u8]);
}

#[test]
fn a_header_cannot_claim_pixels_the_file_does_not_hold() {
    let huge = |bytes: &mut Vec<u8>, at: usize| bytes[at..at + 4].copy_from_slice(&u32::MAX.to_be_bytes());
    let source = Bitmap { width: 2, height: 2, pixels: vec![[9; 4]; 4] };
    let mut bytes = qoi(&source, 4);
    huge(&mut bytes, 4);
    huge(&mut bytes, 8);
    assert_eq!(decode(Format::Qoi, &bytes, NO_LIMIT), Err(Error::TooLarge));
    bytes[4..12].copy_from_slice(&[0, 0, 0x20, 0, 0, 0, 0x20, 0]);
    let overstated = Err(Error::Malformed("the header claims more pixels than the file holds"));
    assert_eq!(decode(Format::Qoi, &bytes, NO_LIMIT), overstated);
    let packed = [0, 0, 10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x20, 0, 0x20, 24, 0x20, 0xff, 1, 2, 3];
    assert_eq!(decode(Format::Tga, &packed, NO_LIMIT), overstated);
    assert_eq!(decode(Format::Pnm, b"P3 8192 8192 255 1 2 3", NO_LIMIT), overstated);
    assert!(matches!(decode(Format::Pnm, b"P6 8192 8192 255\n123", NO_LIMIT), Err(Error::Malformed(_))));
    assert!(matches!(decode(Format::Pnm, b"P5 0 3 255\n", NO_LIMIT), Err(Error::Malformed(_))));
}

/// A damaged file is an error or some image, never a panic or an out-of-range size.
#[test]
fn damaged_files_stay_contained() {
    cases(|random, source| {
        let spec =
            Tga { kind: 2, depth: 32, alpha_bits: 8, right_to_left: false, top_first: true, map: Vec::new(), first: 0 };
        let rgb = flat(&source, |[r, g, b, _]| [r, g, b]);
        let files = [
            (Format::Qoi, qoi(&source, 4), 8),
            (Format::Tga, tga(random, &source, &spec, true, |i| source.pixels[i].to_vec()), 0),
            (Format::Pnm, [format!("P6 {} {} 255\n", source.width, source.height).as_bytes(), &rgb].concat(), 0),
        ];
        for (format, bytes, padding) in files {
            let attempt = |bytes: &[u8]| {
                let result = decode(format, bytes, 64);
                if let Ok(bitmap) = &result {
                    assert!(bitmap.width.max(bitmap.height) <= 64);
                    assert_eq!(bitmap.pixels.len(), (bitmap.width * bitmap.height) as usize);
                }
                result.is_ok()
            };
            assert_eq!(Format::of(&bytes), Some(format));
            let cut = random.below((bytes.len() - padding) as u32) as usize;
            assert!(!attempt(&bytes[..cut]), "{format:?} accepted a file cut at {cut} of {}", bytes.len());
            for _ in 0..20 {
                let mut damaged = bytes.clone();
                for _ in 0..=random.below(3) {
                    let at = random.below(damaged.len() as u32) as usize;
                    damaged[at] = random.byte();
                }
                attempt(&damaged);
            }
        }
    });
}

#[test]
fn other_files_are_left_to_the_system_error() {
    let png = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR\0\0\0\x02\0\0\0\x01";
    let ico = b"\0\0\x01\0\x01\0\x20\x20\0\0\x01\0\x20\0\xa8\x10\0\0\x16\0";
    for other in [&png[..], ico, b"\xff\xd8\xff\xe0\0\x10JFIF\0\x01\x01\0\0\x01\0\x01", b"P9 1 1", b"PK\x03\x04", b"", &[0; 64]] {
        assert_eq!(Format::of(other), None, "{other:?}");
    }
}
