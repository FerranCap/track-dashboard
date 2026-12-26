param([switch]$Capture, [int]$X, [int]$Y, [int]$Width, [int]$Height)

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition 'using System.Runtime.InteropServices; public static class ScreenDpi { [DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); }'
[void][ScreenDpi]::SetProcessDPIAware()
if ($Capture) {
    $bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
    $region = New-Object System.Drawing.Rectangle $X, $Y, $Width, $Height
    if ($Width -lt 2 -or $Height -lt 2 -or -not $bounds.Contains($region)) { throw 'Screen region is unavailable' }
    $bitmap = New-Object System.Drawing.Bitmap $Width, $Height
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    $stream = New-Object System.IO.MemoryStream
    try {
        $graphics.CopyFromScreen($X, $Y, 0, 0, $region.Size)
        $bitmap.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png)
        [Console]::Out.Write([Convert]::ToBase64String($stream.ToArray()))
    } finally { $stream.Dispose(); $graphics.Dispose(); $bitmap.Dispose() }
    exit
}
Add-Type -TypeDefinition @'
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Windows.Forms;
using System.Runtime.InteropServices;

public class ScreenRegionSelector : Form {
    [DllImport("user32.dll")] private static extern bool SetProcessDPIAware();
    private Bitmap screen;
    private Point start;
    private Rectangle selection;
    private bool dragging;
    public string Result;
    public int RegionX, RegionY, RegionWidth, RegionHeight;

    public ScreenRegionSelector() {
        SetProcessDPIAware();
        Rectangle bounds = SystemInformation.VirtualScreen;
        screen = new Bitmap(bounds.Width, bounds.Height);
        using (Graphics graphics = Graphics.FromImage(screen)) {
            graphics.CopyFromScreen(bounds.Location, Point.Empty, bounds.Size);
        }
        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.Manual;
        Bounds = bounds;
        TopMost = true;
        ShowInTaskbar = false;
        DoubleBuffered = true;
        Cursor = Cursors.Cross;
        KeyPreview = true;
    }
    protected override void OnPaint(PaintEventArgs e) {
        e.Graphics.DrawImageUnscaled(screen, 0, 0);
        using (Brush shade = new SolidBrush(Color.FromArgb(95, 0, 0, 0))) e.Graphics.FillRectangle(shade, ClientRectangle);
        if (selection.Width > 0 && selection.Height > 0) {
            e.Graphics.DrawImage(screen, selection, selection, GraphicsUnit.Pixel);
            using (Pen pen = new Pen(Color.DeepSkyBlue, 2)) e.Graphics.DrawRectangle(pen, selection);
        }
        using (Brush brush = new SolidBrush(Color.White))
        using (Font font = new Font("Segoe UI", 14, FontStyle.Bold))
            e.Graphics.DrawString("Drag to select. Esc to cancel.", font, brush, 20, 20);
    }
    protected override void OnMouseDown(MouseEventArgs e) {
        if (e.Button != MouseButtons.Left) return;
        start = e.Location; selection = Rectangle.Empty; dragging = true; Invalidate();
    }
    protected override void OnMouseMove(MouseEventArgs e) {
        if (!dragging) return;
        selection = Rectangle.FromLTRB(Math.Min(start.X, e.X), Math.Min(start.Y, e.Y), Math.Max(start.X, e.X), Math.Max(start.Y, e.Y));
        Invalidate();
    }
    protected override void OnMouseUp(MouseEventArgs e) {
        if (!dragging || e.Button != MouseButtons.Left) return;
        dragging = false;
        selection.Intersect(ClientRectangle);
        if (selection.Width < 2 || selection.Height < 2) { selection = Rectangle.Empty; Invalidate(); return; }
        RegionX = Left + selection.X; RegionY = Top + selection.Y;
        RegionWidth = selection.Width; RegionHeight = selection.Height;
        using (Bitmap crop = screen.Clone(selection, PixelFormat.Format32bppArgb))
        using (MemoryStream stream = new MemoryStream()) {
            crop.Save(stream, ImageFormat.Png);
            Result = Convert.ToBase64String(stream.ToArray());
        }
        Close();
    }
    protected override void OnKeyDown(KeyEventArgs e) { if (e.KeyCode == Keys.Escape) Close(); }
    protected override void Dispose(bool disposing) { if (disposing && screen != null) screen.Dispose(); base.Dispose(disposing); }
}
'@ -ReferencedAssemblies System.Windows.Forms,System.Drawing
$selector = New-Object ScreenRegionSelector
try {
    [void]$selector.ShowDialog()
    if ($selector.Result) {
        $result = @{image = $selector.Result; region = @{x = $selector.RegionX; y = $selector.RegionY; width = $selector.RegionWidth; height = $selector.RegionHeight}}
        [Console]::Out.Write(($result | ConvertTo-Json -Compress))
    }
} finally { $selector.Dispose() }
