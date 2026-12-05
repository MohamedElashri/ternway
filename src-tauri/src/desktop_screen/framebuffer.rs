use crate::vnc::engine::{DrawTarget, Rect};
use image::codecs::png::{CompressionType, FilterType, PngEncoder};
use image::{ExtendedColorType, ImageEncoder};
use std::sync::Mutex;
use std::time::Duration;
use tokio::sync::Notify;

#[derive(Clone, Copy)]
struct Area {
    left: usize,
    top: usize,
    right: usize,
    bottom: usize,
}

impl From<&Rect> for Area {
    fn from(rect: &Rect) -> Self {
        let left = usize::from(rect.x);
        let top = usize::from(rect.y);
        Self {
            left,
            top,
            right: left + usize::from(rect.width),
            bottom: top + usize::from(rect.height),
        }
    }
}

impl Area {
    fn width(self) -> usize {
        self.right - self.left
    }
    fn height(self) -> usize {
        self.bottom - self.top
    }

    fn union(self, other: Self) -> Self {
        Self {
            left: self.left.min(other.left),
            top: self.top.min(other.top),
            right: self.right.max(other.right),
            bottom: self.bottom.max(other.bottom),
        }
    }
}

#[derive(Default)]
struct Pixels {
    width: u16,
    height: u16,
    data: Vec<u8>,
    dirty: Option<Area>,
}

impl Pixels {
    fn entire(&self) -> Area {
        Area {
            left: 0,
            top: 0,
            right: usize::from(self.width),
            bottom: usize::from(self.height),
        }
    }

    fn update(&mut self, area: Area, mut draw: impl FnMut(&mut [u8], usize)) -> bool {
        if area.width() == 0
            || area.height() == 0
            || area.right > usize::from(self.width)
            || area.bottom > usize::from(self.height)
        {
            return false;
        }
        let count = area.width() * 4;
        for (row, y) in (area.top..area.bottom).enumerate() {
            let at = (y * usize::from(self.width) + area.left) * 4;
            draw(&mut self.data[at..at + count], row);
        }
        self.dirty = Some(self.dirty.map_or(area, |previous| previous.union(area)));
        true
    }
}

#[derive(Default)]
pub(super) struct Framebuffer {
    pixels: Mutex<Pixels>,
    updates: Notify,
}

impl Framebuffer {
    pub(super) fn put_with_stride(&self, rect: &Rect, source: &[u8], stride: usize) {
        let area: Area = rect.into();
        if area.right * 4 > stride || area.bottom.saturating_mul(stride) > source.len() {
            return;
        }
        self.update(area, |row, index| {
            let start = (area.top + index) * stride + area.left * 4;
            row.copy_from_slice(&source[start..start + row.len()]);
        });
    }

    fn update(&self, area: Area, draw: impl FnMut(&mut [u8], usize)) {
        let changed = self
            .pixels
            .lock()
            .is_ok_and(|mut pixels| pixels.update(area, draw));
        if changed {
            self.updates.notify_one();
        }
    }

    /// Keep a fetch parked while the display is idle. The notification permit
    /// also covers an update that arrives between checking and awaiting it.
    pub(super) async fn wait_for_frame(&self, full: bool) -> Result<bool, String> {
        let wait = async {
            loop {
                let ready = self
                    .pixels
                    .lock()
                    .map_err(|error| error.to_string())
                    .map(|pixels| pixels.width > 0 && (full || pixels.dirty.is_some()))?;
                if ready {
                    return Ok(true);
                }
                self.updates.notified().await;
            }
        };
        tokio::time::timeout(Duration::from_millis(500), wait)
            .await
            .unwrap_or(Ok(false))
    }

    /// Snapshot changed pixels while locked, then encode without blocking the decoder.
    pub(super) fn take(&self, full: bool) -> Result<Vec<u8>, String> {
        let (width, height, area, mut raw) = {
            let mut pixels = self.pixels.lock().map_err(|error| error.to_string())?;
            if pixels.width == 0 {
                return Ok(Vec::new());
            }
            let dirty = pixels.dirty.take();
            let area = if full {
                pixels.entire()
            } else if let Some(dirty) = dirty {
                dirty
            } else {
                return Ok(Vec::new());
            };
            let mut raw = Vec::with_capacity(area.width() * area.height() * 4);
            for y in area.top..area.bottom {
                let left = (y * usize::from(pixels.width) + area.left) * 4;
                raw.extend_from_slice(&pixels.data[left..left + area.width() * 4]);
            }
            (pixels.width, pixels.height, area, raw)
        };
        // The RFB fourth byte is padding, regardless of what the server sent.
        for pixel in raw.chunks_exact_mut(4) {
            pixel[3] = 255;
        }
        let mut message = Vec::new();
        for field in [width, height, area.left as u16, area.top as u16] {
            message.extend_from_slice(&field.to_le_bytes());
        }
        PngEncoder::new_with_quality(&mut message, CompressionType::Fast, FilterType::NoFilter)
            .write_image(
                &raw,
                area.width() as u32,
                area.height() as u32,
                ExtendedColorType::Rgba8,
            )
            .map_err(|error| format!("Could not render the desktop frame: {error}"))?;
        Ok(message)
    }
}

impl DrawTarget for Framebuffer {
    fn resize(&self, width: u16, height: u16) {
        let Ok(mut pixels) = self.pixels.lock() else {
            return;
        };
        let count = usize::from(width) * usize::from(height);
        if count == 0 || count > 8_294_400 || (pixels.width, pixels.height) == (width, height) {
            return;
        }
        pixels.width = width;
        pixels.height = height;
        pixels.data = vec![0; count * 4];
        pixels.dirty = Some(pixels.entire());
        drop(pixels);
        self.updates.notify_one();
    }

    fn fill(&self, rect: &Rect, color: [u8; 4]) {
        self.update(rect.into(), |row, _| {
            for pixel in row.chunks_exact_mut(4) {
                pixel.copy_from_slice(&color);
            }
        });
    }

    fn put(&self, rect: &Rect, data: &[u8]) {
        let stride = usize::from(rect.width) * 4;
        if data.len() != stride * usize::from(rect.height) {
            return;
        }
        self.update(rect.into(), |row, index| {
            row.copy_from_slice(&data[index * stride..(index + 1) * stride])
        });
    }

    fn copy(&self, destination: &Rect, source: &Rect) {
        let Ok(mut pixels) = self.pixels.lock() else {
            return;
        };
        let source: Area = source.into();
        let destination: Area = destination.into();
        let screen = pixels.entire();
        if source.width() == 0
            || source.height() == 0
            || source.right > screen.right
            || destination.right > screen.right
            || source.bottom > screen.bottom
            || destination.bottom > screen.bottom
            || source.width() != destination.width()
            || source.height() != destination.height()
        {
            return;
        }
        let stride = screen.width() * 4;
        let width = source.width() * 4;
        let height = source.height();
        for i in 0..height {
            let row = if destination.top > source.top {
                height - i - 1
            } else {
                i
            };
            let from = (source.top + row) * stride + source.left * 4;
            let to = (destination.top + row) * stride + destination.left * 4;
            pixels.data.copy_within(from..from + width, to);
        }
        pixels.dirty = Some(
            pixels
                .dirty
                .map_or(destination, |previous| previous.union(destination)),
        );
        drop(pixels);
        self.updates.notify_one();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn idle_fetch_waits_for_damage_and_full_frames_stay_available() {
        let frame = Framebuffer::default();
        frame.resize(16, 16);
        assert!(frame.wait_for_frame(false).await.unwrap());
        assert!(!frame.take(false).unwrap().is_empty());
        assert!(frame.wait_for_frame(true).await.unwrap());

        let next = frame.wait_for_frame(false);
        tokio::pin!(next);
        assert!(tokio::time::timeout(Duration::from_millis(10), &mut next).await.is_err());
        frame.fill(
            &Rect {
                x: 2,
                y: 3,
                width: 4,
                height: 5,
            },
            [16, 32, 48, 0],
        );
        assert!(next.await.unwrap());
        let packet = frame.take(false).unwrap();
        assert_eq!(&packet[..8], &[16, 0, 16, 0, 2, 0, 3, 0]);
    }
}
