using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;

namespace RemoteSupport
{
    /// <summary>
    /// Captures the whole virtual desktop (every monitor), scales it down to a
    /// configurable width and encodes it as PNG.
    ///
    /// A cheap 16x9 fingerprint of every frame is compared with the previous
    /// one, so a still screen costs nothing: no encode, no traffic.
    /// </summary>
    public sealed class ScreenCapture : IDisposable
    {
        public int MaxWidth = 1280;

        Bitmap _full;
        Bitmap _scaled;
        Bitmap _fingerprint;
        Graphics _scaleG;
        Graphics _fingerG;
        long _lastFingerprint = -1;

        public byte[] Capture(out int width, out int height, out bool changed)
        {
            width = 0;
            height = 0;
            changed = false;

            InputInjector.VirtualScreen(out int vx, out int vy, out int vw, out int vh);

            if (_full == null || _full.Width != vw || _full.Height != vh)
            {
                Dispose();
                _full = new Bitmap(vw, vh, PixelFormat.Format24bppRgb);
            }

            using (var g = Graphics.FromImage(_full))
            {
                g.CopyFromScreen(vx, vy, 0, 0, new Size(vw, vh), CopyPixelOperation.SourceCopy);
            }

            int targetW = Math.Min(MaxWidth, vw);
            int targetH = (int)Math.Round(vh * (targetW / (double)vw));
            if (_scaled == null || _scaled.Width != targetW || _scaled.Height != targetH)
            {
                _scaled?.Dispose();
                _scaled = new Bitmap(targetW, targetH, PixelFormat.Format24bppRgb);
                _scaleG?.Dispose();
                _scaleG = Graphics.FromImage(_scaled);
                _scaleG.InterpolationMode = InterpolationMode.Bilinear;
                _scaleG.PixelOffsetMode = PixelOffsetMode.HighSpeed;
                _scaleG.CompositingQuality = CompositingQuality.HighSpeed;
            }

            _scaleG.DrawImage(_full, new Rectangle(0, 0, targetW, targetH), new Rectangle(0, 0, vw, vh), GraphicsUnit.Pixel);

            long fingerprint = Fingerprint();
            width = targetW;
            height = targetH;
            if (fingerprint == _lastFingerprint) return null;
            _lastFingerprint = fingerprint;
            changed = true;

            using (var ms = new MemoryStream(64 * 1024))
            {
                _scaled.Save(ms, ImageFormat.Png);
                return ms.ToArray();
            }
        }

        /// <summary>16x9 greyscale fingerprint used to skip unchanged frames.</summary>
        long Fingerprint()
        {
            if (_fingerprint == null)
            {
                _fingerprint = new Bitmap(16, 9, PixelFormat.Format24bppRgb);
                _fingerG = Graphics.FromImage(_fingerprint);
                _fingerG.InterpolationMode = InterpolationMode.Low;
            }
            _fingerG.DrawImage(_scaled, new Rectangle(0, 0, 16, 9), new Rectangle(0, 0, _scaled.Width, _scaled.Height), GraphicsUnit.Pixel);
            long hash = 17;
            for (int y = 0; y < 9; y++)
            {
                for (int x = 0; x < 16; x++)
                {
                    var c = _fingerprint.GetPixel(x, y);
                    int grey = (c.R * 3 + c.G * 5 + c.B * 2) / 10;
                    hash = hash * 31 + grey;
                }
            }
            return hash;
        }

        public void Reset() => _lastFingerprint = -1;

        public void Dispose()
        {
            _scaleG?.Dispose();
            _scaled?.Dispose();
            _fingerG?.Dispose();
            _fingerprint?.Dispose();
            _full?.Dispose();
            _scaleG = null;
            _scaled = null;
            _fingerG = null;
            _fingerprint = null;
            _full = null;
            _lastFingerprint = -1;
        }
    }
}
