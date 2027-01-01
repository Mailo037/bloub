// Pictures of the screens, and turning pixels into files. Pixels are rows of blue, green, red,
// alpha from top to bottom, like in Electron, and travel as base64.
use base64::{engine::general_purpose::STANDARD, Engine};
use image::codecs::{jpeg::JpegEncoder, png::PngEncoder};
use image::{imageops, ExtendedColorType, ImageEncoder, RgbaImage};
use serde_json::{json, Value};
use tauri::AppHandle;
use windows::Win32::Foundation::HWND;
use windows::Win32::Graphics::Gdi::{
    CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetDIBits, ReleaseDC, SelectObject, SetBrushOrgEx, SetStretchBltMode, StretchBlt, BITMAPINFO, BITMAPINFOHEADER, BI_RGB,
    DIB_RGB_COLORS, HALFTONE, SRCCOPY,
};

/// One part of the desktop, drawn into `width` x `height`. Windows leaves out what is protected from pictures.
fn grab(x: i32, y: i32, from: (i32, i32), (width, height): (i32, i32)) -> Result<Vec<u8>, String> {
    let mut pixels = vec![0u8; width as usize * height as usize * 4];
    let mut info = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: width,
            biHeight: -height, // from top to bottom
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        },
        ..Default::default()
    };
    let rows = unsafe {
        let desktop = GetDC(None::<HWND>);
        let memory = CreateCompatibleDC(Some(desktop));
        let bitmap = CreateCompatibleBitmap(desktop, width, height);
        let before = SelectObject(memory, bitmap.into());
        SetStretchBltMode(memory, HALFTONE);
        let _ = SetBrushOrgEx(memory, 0, 0, None);
        let drawn = StretchBlt(memory, 0, 0, width, height, Some(desktop), x, y, from.0, from.1, SRCCOPY).as_bool();
        SelectObject(memory, before);
        let rows = if drawn { GetDIBits(memory, bitmap, 0, height as u32, Some(pixels.as_mut_ptr() as _), &mut info, DIB_RGB_COLORS) } else { 0 };
        let _ = DeleteObject(bitmap.into());
        let _ = DeleteDC(memory);
        ReleaseDC(None::<HWND>, desktop);
        rows
    };
    if rows == 0 {
        return Err("Windows gives no picture of the screen".into()); // a locked PC
    }
    for pixel in pixels.chunks_exact_mut(4) {
        pixel[3] = 255;
    }
    Ok(pixels)
}

/// Every screen, at most `width` x `height` and never larger than it is.
fn screens(app: &AppHandle, message: &Value) -> Result<Value, String> {
    let most = |name: &str| message[name].as_f64().unwrap_or(f64::MAX);
    let mut all = Vec::new();
    for monitor in app.available_monitors().map_err(|error| error.to_string())? {
        let (at, size) = (monitor.position(), monitor.size());
        let (w, h) = (size.width as f64, size.height as f64);
        let scale = (most("width") / w).min(most("height") / h).min(1.0);
        let fit = |length: f64| ((length * scale).round() as i32).max(1);
        let to = (fit(w), fit(h));
        let pixels = grab(at.x, at.y, (size.width as i32, size.height as i32), to)?;
        all.push(json!({ "name": monitor.name(), "width": to.0, "height": to.1, "data": STANDARD.encode(pixels) }));
    }
    Ok(all.into())
}

fn read(message: &Value) -> Result<RgbaImage, String> {
    let side = |name: &str| message[name].as_u64().unwrap_or(0) as u32;
    let data = STANDARD.decode(message["data"].as_str().unwrap_or_default()).map_err(|error| error.to_string())?;
    RgbaImage::from_raw(side("width"), side("height"), data).ok_or_else(|| "The picture is not as large as it says".into())
}

fn swap(pixels: &mut [u8]) {
    for pixel in pixels.chunks_exact_mut(4) {
        pixel.swap(0, 2);
    }
}

fn encode(message: &Value) -> Result<Value, String> {
    let mut image = read(message)?;
    swap(&mut image);
    let (width, height) = image.dimensions();
    let mut file = Vec::new();
    match message["quality"].as_u64() {
        Some(quality) => {
            let rgb: Vec<u8> = image.chunks_exact(4).flat_map(|pixel| [pixel[0], pixel[1], pixel[2]]).collect();
            JpegEncoder::new_with_quality(&mut file, quality as u8).write_image(&rgb, width, height, ExtendedColorType::Rgb8)
        }
        None => PngEncoder::new(&mut file).write_image(&image, width, height, ExtendedColorType::Rgba8),
    }
    .map_err(|error| error.to_string())?;
    Ok(STANDARD.encode(file).into())
}

fn resize(message: &Value) -> Result<Value, String> {
    let to = |name: &str| (message["to"][name].as_u64().unwrap_or(1) as u32).max(1);
    Ok(STANDARD.encode(imageops::resize(&read(message)?, to("width"), to("height"), imageops::FilterType::CatmullRom).as_raw()).into())
}

pub fn handle(app: &AppHandle, op: &str, message: &Value) -> Result<Value, String> {
    match op {
        "picture.screens" => screens(app, message),
        "picture.encode" => encode(message),
        "picture.resize" => resize(message),
        _ => Err(format!("unknown: {op}")),
    }
}
