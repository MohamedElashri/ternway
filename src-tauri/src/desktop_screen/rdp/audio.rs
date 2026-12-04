use ironrdp_rdpsnd::client::RdpsndClientHandler;
use ironrdp_rdpsnd::pdu::{AudioFormat, PitchPdu, VolumePdu, WaveFormat};
use std::borrow::Cow;
use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use std::time::Duration;

#[derive(Debug, Default)]
pub(in crate::desktop_screen) struct AudioBuffer(Mutex<VecDeque<Vec<u8>>>);

impl AudioBuffer {
    pub(in crate::desktop_screen) fn take(&self) -> Vec<u8> {
        self.0
            .lock()
            .map(|mut buffer| buffer.drain(..).flatten().collect())
            .unwrap_or_default()
    }
}

#[derive(Debug)]
pub(super) struct Speaker {
    buffer: Arc<AudioBuffer>,
    formats: Vec<AudioFormat>,
    gain: [f32; 2],
}

impl Speaker {
    pub(super) fn new(buffer: Arc<AudioBuffer>) -> Self {
        let formats = [2, 1]
            .into_iter()
            .flat_map(|channels| {
                [48_000, 44_100, 22_050]
                    .into_iter()
                    .map(move |rate| AudioFormat {
                        format: WaveFormat::PCM,
                        n_channels: channels,
                        n_samples_per_sec: rate,
                        n_avg_bytes_per_sec: rate * u32::from(channels) * 2,
                        n_block_align: channels * 2,
                        bits_per_sample: 16,
                        data: None,
                    })
            })
            .collect();
        Self {
            buffer,
            formats,
            gain: [1.0; 2],
        }
    }
}

impl RdpsndClientHandler for Speaker {
    fn get_formats(&self) -> &[AudioFormat] {
        &self.formats
    }

    fn wave(&mut self, format: &AudioFormat, _time: u32, data: Cow<'_, [u8]>) {
        let channels = usize::from(format.n_channels);
        if !self.formats.iter().any(|allowed| {
            allowed.format == format.format
                && allowed.n_channels == format.n_channels
                && allowed.n_samples_per_sec == format.n_samples_per_sec
                && allowed.bits_per_sample == format.bits_per_sample
        }) || data.len() > 96_000
            || data.len() % (channels * 2) != 0
        {
            return;
        }
        let mut block = Vec::with_capacity(data.len() + 10);
        block.extend_from_slice(&format.n_samples_per_sec.to_le_bytes());
        block.extend_from_slice(&format.n_channels.to_le_bytes());
        block.extend_from_slice(&(data.len() as u32).to_le_bytes());
        for (index, sample) in data.chunks_exact(2).enumerate() {
            let sound =
                i16::from_le_bytes([sample[0], sample[1]]) as f32 * self.gain[index % channels];
            block.extend_from_slice(&(sound as i16).to_le_bytes());
        }
        if let Ok(mut buffer) = self.buffer.0.lock() {
            while buffer.iter().map(Vec::len).sum::<usize>() + block.len() > 96_010 {
                buffer.pop_front();
            }
            buffer.push_back(block);
        }
    }

    fn playback_latency(&self) -> Duration {
        Duration::from_millis(100)
    }

    fn set_volume(&mut self, volume: VolumePdu) {
        self.gain = [
            f32::from(volume.volume_left) / 65_535.0,
            f32::from(volume.volume_right) / 65_535.0,
        ];
    }

    fn set_pitch(&mut self, _pitch: PitchPdu) {}

    fn close(&mut self) {
        let _ = self.buffer.take();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn negotiates_pcm_and_keeps_a_bounded_playback_queue() {
        let queue = Arc::new(AudioBuffer::default());
        let mut speaker = Speaker::new(queue.clone());
        let format = speaker.get_formats()[0].clone();
        let stereo = [0x00, 0x80, 0xff, 0x7f];
        speaker.wave(&format, 0, Cow::Borrowed(&stereo));
        let block = queue.take();
        assert_eq!(&block[..4], &48_000u32.to_le_bytes());
        assert_eq!(&block[4..6], &2u16.to_le_bytes());
        assert_eq!(&block[6..10], &4u32.to_le_bytes());
        assert_eq!(&block[10..], &stereo);
        for _ in 0..5 {
            speaker.wave(&format, 0, Cow::Owned(vec![0; 24_000]));
        }
        assert_eq!(queue.take().len(), 3 * 24_010);
    }
}
