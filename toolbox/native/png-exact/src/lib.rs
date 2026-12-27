//! A PNG taken apart, and put together again byte for byte.
//!
//! The seal of a run holds the sha256 of every screenshot, so a smaller screenshot may not be another file.
//! `split` gives the pixels, which another format holds in half the room, and a small recipe: the chunks around
//! the picture, the filter of every row, and where the compressor of the browser chose otherwise than
//! preflate predicts. `join` writes the PNG again from those two. `split` runs `join` itself and refuses a
//! picture that does not come back the same.
//!
//! The recipe is a format on disk: archives hold it for years. A change to it, or to the version of preflate-rs,
//! needs a new method number in toolbox/src/lib/pack.ts, beside the old one.

use preflate_rs::{preflate_whole_deflate_stream, recreate_whole_deflate_stream, PreflateConfig};

const SIGNATURE: [u8; 8] = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/// The largest picture that is taken apart, in bytes of pixels: the memory of WebAssembly ends somewhere.
const LIMIT: usize = 400 * 1024 * 1024;

struct Split {
    width: usize,
    height: usize,
    channels: usize,
    recipe: Vec<u8>,
    pixels: Vec<u8>,
}

fn u32_at(bytes: &[u8], at: usize) -> Option<usize> {
    Some(u32::from_be_bytes(bytes.get(at..at.checked_add(4)?)?.try_into().ok()?) as usize)
}

fn crc_table() -> [u32; 256] {
    let mut table = [0u32; 256];
    for (index, slot) in table.iter_mut().enumerate() {
        let mut value = index as u32;
        for _ in 0..8 {
            value = if value & 1 == 1 { 0xedb8_8320 ^ (value >> 1) } else { value >> 1 };
        }
        *slot = value;
    }
    table
}

fn adler(bytes: &[u8]) -> u32 {
    let (mut a, mut b) = (1u32, 0u32);
    for part in bytes.chunks(5552) {
        for byte in part {
            a += u32::from(*byte);
            b += a;
        }
        a %= 65521;
        b %= 65521;
    }
    (b << 16) | a
}

fn paeth(a: u8, b: u8, c: u8) -> u8 {
    let p = i32::from(a) + i32::from(b) - i32::from(c);
    let (pa, pb, pc) = ((p - i32::from(a)).abs(), (p - i32::from(b)).abs(), (p - i32::from(c)).abs());
    if pa <= pb && pa <= pc {
        a
    } else if pb <= pc {
        b
    } else {
        c
    }
}

/// What a filter predicts for the byte at `x`, from the row itself and the row above.
#[inline(always)]
fn predict(filter: u8, row: &[u8], above: &[u8], x: usize, channels: usize) -> u8 {
    let left = if x >= channels { row[x - channels] } else { 0 };
    match filter {
        1 => left,
        2 => above[x],
        3 => ((u16::from(left) + u16::from(above[x])) / 2) as u8,
        4 => paeth(left, above[x], if x >= channels { above[x - channels] } else { 0 }),
        _ => 0,
    }
}

fn put(out: &mut Vec<u8>, bytes: &[u8]) {
    out.extend_from_slice(&(bytes.len() as u32).to_be_bytes());
    out.extend_from_slice(bytes);
}

fn split(png: &[u8]) -> Option<Split> {
    if png.get(..8)? != SIGNATURE || png.get(12..16)? != b"IHDR" {
        return None;
    }
    let (width, height) = (u32_at(png, 16)?, u32_at(png, 20)?);
    // Eight bits per channel, in color with or without transparency, not interlaced: what a browser and pngjs write.
    let channels = match png.get(24..29)? {
        [8, 2, 0, 0, 0] => 3,
        [8, 6, 0, 0, 0] => 4,
        _ => return None,
    };
    let stride = width.checked_mul(channels)?;
    if width == 0 || height == 0 || stride.checked_add(1)?.checked_mul(height)? > LIMIT {
        return None;
    }

    // The data of the picture: one row of IDAT chunks, with everything before and after kept as it is.
    let (mut at, mut start, mut end) = (8, 0, 0);
    let (mut data, mut lengths) = (Vec::with_capacity(png.len()), Vec::new());
    while at < png.len() {
        let length = u32_at(png, at)?;
        let next = at.checked_add(12)?.checked_add(length)?;
        if next > png.len() {
            return None;
        }
        if png.get(at + 4..at + 8)? == b"IDAT" {
            if lengths.is_empty() {
                start = at;
            } else if end != at {
                return None;
            }
            data.extend_from_slice(&png[at + 8..at + 8 + length]);
            lengths.extend_from_slice(&(length as u32).to_be_bytes());
            end = next;
        }
        at = next;
    }
    if data.len() < 6 {
        return None;
    }

    let config = PreflateConfig { plain_text_limit: LIMIT, verify_compression: false, ..PreflateConfig::default() };
    let (result, plain) = preflate_whole_deflate_stream(&data[2..data.len() - 4], &config).ok()?;
    let raw = plain.text();
    if raw.len() != (stride + 1) * height {
        return None;
    }

    let mut filters = Vec::with_capacity(height);
    let mut pixels = vec![0u8; stride * height];
    let nothing = vec![0u8; stride];
    for (y, line) in raw.chunks_exact(stride + 1).enumerate() {
        let filter = line[0];
        if filter > 4 {
            return None;
        }
        filters.push(filter);
        let (before, rest) = pixels.split_at_mut(y * stride);
        let above = if y == 0 { &nothing[..] } else { &before[(y - 1) * stride..] };
        let row = &mut rest[..stride];
        for x in 0..stride {
            row[x] = line[x + 1].wrapping_add(predict(filter, row, above, x, channels));
        }
    }

    let mut recipe = Vec::new();
    put(&mut recipe, &png[..start]);
    put(&mut recipe, &png[end..]);
    put(&mut recipe, &lengths);
    put(&mut recipe, &data[..2]);
    put(&mut recipe, &filters);
    put(&mut recipe, &result.corrections);
    if join(&recipe, &pixels)? != png {
        return None;
    }
    Some(Split { width, height, channels, recipe, pixels })
}

fn join(recipe: &[u8], pixels: &[u8]) -> Option<Vec<u8>> {
    let mut at = 0;
    let mut take = || -> Option<&[u8]> {
        let length = u32_at(recipe, at)?;
        let part = recipe.get(at + 4..(at + 4).checked_add(length)?)?;
        at += 4 + length;
        Some(part)
    };
    let (head, tail, lengths, zlib, filters, corrections) = (take()?, take()?, take()?, take()?, take()?, take()?);
    let height = filters.len();
    if height == 0 || pixels.len() % height != 0 {
        return None;
    }
    let stride = pixels.len() / height;
    let channels = if *head.get(25)? == 6 { 4 } else { 3 };

    let mut raw = Vec::with_capacity(pixels.len() + height);
    let nothing = vec![0u8; stride];
    for (y, row) in pixels.chunks_exact(stride).enumerate() {
        let above = if y == 0 { &nothing[..] } else { &pixels[(y - 1) * stride..y * stride] };
        raw.push(filters[y]);
        for x in 0..stride {
            raw.push(row[x].wrapping_sub(predict(filters[y], row, above, x, channels)));
        }
    }

    let mut data = zlib.to_vec();
    data.extend_from_slice(&recreate_whole_deflate_stream(&raw, corrections).ok()?);
    data.extend_from_slice(&adler(&raw).to_be_bytes());

    let table = crc_table();
    let mut png = head.to_vec();
    let mut from = 0usize;
    for length in lengths.chunks_exact(4) {
        let size = u32_at(length, 0)?;
        let part = data.get(from..from.checked_add(size)?)?;
        from += size;
        png.extend_from_slice(length);
        let chunk = png.len();
        png.extend_from_slice(b"IDAT");
        png.extend_from_slice(part);
        let crc = png[chunk..].iter().fold(u32::MAX, |crc, byte| table[((crc ^ u32::from(*byte)) & 0xff) as usize] ^ (crc >> 8));
        png.extend_from_slice(&(!crc).to_be_bytes());
    }
    if from != data.len() {
        return None;
    }
    png.extend_from_slice(tail);
    Some(png)
}

// The surface for toolbox/src/lib/png-exact.ts. Every buffer that crosses is made by `reserve` and goes with `release`.

/// Room for `length` bytes in the memory of the module.
#[no_mangle]
pub extern "C" fn reserve(length: usize) -> *mut u8 {
    Box::into_raw(vec![0u8; length].into_boxed_slice()).cast()
}

/// # Safety
/// `pointer` and `length` are those of one buffer from `reserve`, `png_split` or `png_join`, not released before.
#[no_mangle]
pub unsafe extern "C" fn release(pointer: *mut u8, length: usize) {
    drop(Box::from_raw(std::ptr::slice_from_raw_parts_mut(pointer, length)));
}

/// Hand over `bytes`: the pointer goes in the first word of `out`, the length in the second.
unsafe fn hand_over(bytes: Vec<u8>, out: *mut u32) {
    let bytes = bytes.into_boxed_slice();
    *out.add(1) = bytes.len() as u32;
    *out = Box::into_raw(bytes).cast::<u8>() as usize as u32;
}

/// Takes a PNG apart. `out` gets seven words: the recipe, the pixels (pointer and length each), width, height, channels.
///
/// # Safety
/// `png` holds `length` bytes, and `out` has room for seven words.
#[no_mangle]
pub unsafe extern "C" fn png_split(png: *const u8, length: usize, out: *mut u32) -> u32 {
    let Some(found) = split(std::slice::from_raw_parts(png, length)) else { return 0 };
    hand_over(found.recipe, out);
    hand_over(found.pixels, out.add(2));
    *out.add(4) = found.width as u32;
    *out.add(5) = found.height as u32;
    *out.add(6) = found.channels as u32;
    1
}

/// Writes the PNG again. `out` gets its pointer and length.
///
/// # Safety
/// `recipe` and `pixels` hold as many bytes as said, and `out` has room for two words.
#[no_mangle]
pub unsafe extern "C" fn png_join(recipe: *const u8, recipe_length: usize, pixels: *const u8, pixels_length: usize, out: *mut u32) -> u32 {
    let Some(png) = join(std::slice::from_raw_parts(recipe, recipe_length), std::slice::from_raw_parts(pixels, pixels_length)) else { return 0 };
    hand_over(png, out);
    1
}
