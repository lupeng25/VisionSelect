//! 仅在 Windows 首次导航期间显示，不创建第二个 WebView 或访问用户数据。
use std::{ptr::null_mut, sync::mpsc, time::Duration};
use windows_sys::{
    Win32::{
        Foundation::*,
        Graphics::Gdi::*,
        System::LibraryLoader::GetModuleHandleW,
        UI::{HiDpi::GetDpiForSystem, WindowsAndMessaging::*},
    },
    core::w,
};

const CLASS: *const u16 = w!("VisionSelectStartup");
const WIDTH: i32 = 320;
const HEIGHT: i32 = 224;

// 资源由 tools/render_splash.cjs 从前端的同一份设计生成。随提示线程退出释放。
thread_local! {
    static ART: Option<Vec<u8>> = decode_art();
    static OFFSET: std::cell::Cell<i32> = const { std::cell::Cell::new(0) };
}

fn decode_art() -> Option<Vec<u8>> {
    let bytes = include_bytes!("../icons/startup.png");
    let mut reader = png::Decoder::new(&bytes[..]).read_info().ok()?;
    let mut pixels = vec![0; reader.output_buffer_size()];
    let frame = reader.next_frame(&mut pixels).ok()?;
    // 24 位 DIB 使用 BGR，每行必须按 4 字节对齐。图像宽度为 640。
    if frame.width != (WIDTH * 2) as u32
        || frame.height != (HEIGHT * 2) as u32
        || frame.color_type != png::ColorType::Rgb
        || frame.bit_depth != png::BitDepth::Eight
    {
        return None;
    }
    for pixel in pixels.chunks_exact_mut(3) {
        pixel.swap(0, 2);
    }
    Some(pixels)
}

fn track(width: i32) -> RECT {
    let scale = |x| (x * width + WIDTH / 2) / WIDTH;
    RECT {
        left: scale(80),
        top: scale(188),
        right: scale(240),
        bottom: scale(191),
    }
}

// Tauri 创建工作台后将提示归属到同一进程的主窗口，不改变 WebView2 的启动和焦点顺序。
fn workbench() -> HWND {
    // SAFETY: 只枚举顶层窗口，返回前校验进程归属，不访问其他应用内容。
    unsafe {
        let mut window = null_mut();
        loop {
            window = FindWindowExW(null_mut(), window, w!("Tauri Window"), null_mut());
            if window.is_null() {
                return window;
            }
            let mut process = 0;
            GetWindowThreadProcessId(window, &mut process);
            if process == std::process::id() && IsWindowVisible(window) != 0 {
                return window;
            }
        }
    }
}

pub fn start(directory: Option<std::path::PathBuf>) -> mpsc::Sender<()> {
    let (stop, receiver) = mpsc::channel();
    // WebView2 的创建有时会阻塞主线程，提示窗口独立处理重绘与退出。
    let _ = std::thread::Builder::new()
        .name("startup-feedback".into())
        .spawn(move || {
            // 复用已有数据库时，快速启动无需额外创建、绘制和关闭一个窗口。
            // 等待只发生在提示线程；主窗口、WebView2 和数据库照常并发启动。
            if directory.is_some_and(|path| path.join("visionselect.sqlite").is_file())
                && !matches!(
                    receiver.recv_timeout(Duration::from_millis(500)),
                    Err(mpsc::RecvTimeoutError::Timeout)
                )
            {
                return;
            }
            if ART.with(Option::is_none)
                || !matches!(receiver.try_recv(), Err(mpsc::TryRecvError::Empty))
            {
                return;
            }
            // SAFETY: 此线程独占窗口，所有句柄均在创建线程上使用并销毁。
            unsafe {
                let instance = GetModuleHandleW(null_mut());
                let class = WNDCLASSW {
                    hInstance: instance,
                    lpszClassName: CLASS,
                    lpfnWndProc: Some(procedure),
                    hCursor: LoadCursorW(null_mut(), IDC_ARROW),
                    ..Default::default()
                };
                if RegisterClassW(&class) == 0 {
                    return;
                }
                let scale = |n| n * GetDpiForSystem() as i32 / 96;
                let (width, height) = (scale(WIDTH), scale(HEIGHT));
                let hwnd = CreateWindowExW(
                    WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
                    CLASS,
                    w!("VisionSelect 正在启动"),
                    WS_POPUP,
                    (GetSystemMetrics(SM_CXSCREEN) - width) / 2,
                    (GetSystemMetrics(SM_CYSCREEN) - height) / 2,
                    width,
                    height,
                    null_mut(),
                    null_mut(),
                    instance,
                    null_mut(),
                );
                if !hwnd.is_null() {
                    let mut animate: i32 = 0;
                    SystemParametersInfoW(
                        SPI_GETCLIENTAREAANIMATION,
                        0,
                        (&mut animate as *mut i32).cast(),
                        0,
                    );
                    let line = track(width);
                    let mut msg = MSG::default();
                    let start = std::time::Instant::now();
                    let mut owner: HWND = null_mut();
                    let mut position = None;
                    // 即使脚本未执行也不会长期遮挡主窗口。
                    while start.elapsed() < Duration::from_secs(12) {
                        if !matches!(receiver.try_recv(), Err(mpsc::TryRecvError::Empty)) {
                            break;
                        }
                        if owner.is_null() {
                            owner = workbench();
                            if !owner.is_null() {
                                SetWindowLongPtrW(hwnd, GWLP_HWNDPARENT, owner as isize);
                            }
                        }
                        if !owner.is_null() && IsIconic(owner) == 0 {
                            let mut rect = RECT::default();
                            let mut origin = POINT::default();
                            if GetClientRect(owner, &mut rect) == 0
                                || ClientToScreen(owner, &mut origin) == 0
                            {
                                break;
                            }
                            let x = origin.x + (rect.right - width) / 2;
                            let y = origin.y + (rect.bottom - height) / 2;
                            if position != Some((x, y)) {
                                SetWindowPos(
                                    hwnd,
                                    HWND_TOP,
                                    x,
                                    y,
                                    0,
                                    0,
                                    SWP_NOACTIVATE | SWP_NOSIZE | SWP_SHOWWINDOW,
                                );
                                position = Some((x, y));
                            }
                        }
                        if animate != 0 && IsWindowVisible(hwnd) != 0 {
                            let phase = start.elapsed().as_secs_f64() * std::f64::consts::TAU / 2.4;
                            let offset =
                                ((1.0 - phase.cos()) * 0.35 * f64::from(line.right - line.left))
                                    .round() as i32;
                            if OFFSET.replace(offset) != offset {
                                InvalidateRect(hwnd, &line, 0);
                            }
                        }
                        // 同步窗口消息必须立即处理，不能让主线程等到下一次定时轮询。
                        MsgWaitForMultipleObjectsEx(
                            0,
                            null_mut(),
                            32,
                            QS_ALLINPUT,
                            MWMO_INPUTAVAILABLE,
                        );
                        while PeekMessageW(&mut msg, null_mut(), 0, 0, PM_REMOVE) != 0 {
                            DispatchMessageW(&msg);
                        }
                    }
                    DestroyWindow(hwnd);
                }
                UnregisterClassW(CLASS, instance);
            }
        });
    stop
}

unsafe extern "system" fn procedure(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    // SAFETY: Windows 派发有效的窗口消息，绘图句柄仅在 BeginPaint 与 EndPaint 之间使用。
    unsafe {
        if msg != WM_PAINT {
            return DefWindowProcW(hwnd, msg, wp, lp);
        }
        let mut ps = PAINTSTRUCT::default();
        let dc = BeginPaint(hwnd, &mut ps);
        let mut bounds = RECT::default();
        GetClientRect(hwnd, &mut bounds);
        let line = track(bounds.right);
        // 动效只刷新三像素高的局部，静态图仅在窗口首次显示或被遮挡后重绘。
        if ps.rcPaint.top < line.top || ps.rcPaint.bottom > line.bottom {
            let info = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: WIDTH * 2,
                    biHeight: -HEIGHT * 2,
                    biPlanes: 1,
                    biBitCount: 24,
                    biCompression: BI_RGB,
                    ..Default::default()
                },
                ..Default::default()
            };
            SetStretchBltMode(dc, HALFTONE);
            SetBrushOrgEx(dc, 0, 0, null_mut());
            ART.with(|art| {
                if let Some(data) = art {
                    StretchDIBits(
                        dc,
                        0,
                        0,
                        bounds.right,
                        bounds.bottom,
                        0,
                        0,
                        WIDTH * 2,
                        HEIGHT * 2,
                        data.as_ptr().cast(),
                        &info,
                        DIB_RGB_COLORS,
                        SRCCOPY,
                    );
                }
            });
        }
        let brush = GetStockObject(DC_BRUSH);
        let left = line.left + OFFSET.get();
        let right = left + (line.right - line.left) * 3 / 10;
        for (x1, x2, color) in [
            (line.left, left, 0x524940),
            (left, right, 0xffb791),
            (right, line.right, 0x524940),
        ] {
            SetDCBrushColor(dc, color);
            FillRect(
                dc,
                &RECT {
                    left: x1,
                    right: x2,
                    ..line
                },
                brush,
            );
        }
        EndPaint(hwnd, &ps);
        0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn packaged_art_matches_native_canvas() {
        assert_eq!(decode_art().unwrap().len(), (WIDTH * HEIGHT * 12) as usize);
        for width in [320, 400, 480, 640] {
            let line = track(width);
            assert!(line.left > 0 && line.right == width - line.left && line.top < line.bottom);
        }
    }
}
