using System;
using System.Drawing;
using System.Collections.Generic;
public static class ScreenTablePixels {
    public static List<Rectangle> Dashes(Bitmap input, int left, int width, int top, double unit) {
        var result = new List<Rectangle>();
        bool light = input.GetPixel(left,top).G > 150;
        int start=0, min=width, max=-1;
        for (int y=top; y<input.Height; y++) {
            bool found=false;
            for (int x=0; x<width; x++) {
                int v=input.GetPixel(left+x,y).G;
                if ((light ? 255-v : v) < 120) continue;
                if (max<0) start=y;
                min=Math.Min(min,x);
                max=Math.Max(max,x);
                found=true;
            }
            if (!found && max>=0) {
                int length=max-min+1;
                if (length>=unit*.26 && length<=unit*.75 && y-start<=unit*.27 && length>=2*(y-start))
                    result.Add(new Rectangle(left+min,start,length,y-start));
                min=width;
                max=-1;
            }
        }
        return result;
    }

    // Remove small punctuation from a copy of the volume column only.
    public static Bitmap Digits(Bitmap input, int left, int width, int top, int height) {
        var mask = new Bitmap(width, input.Height);
        using (var graphics = Graphics.FromImage(mask)) graphics.Clear(Color.Black);
        bool light = input.GetPixel(left,top).G > 150;
        bool[,] ink = new bool[width, input.Height];
        for (int y=top; y<input.Height; y++) {
            for (int x=0; x<width; x++) {
                int v = input.GetPixel(x+left,y).G;
                if (light) v = 255-v;
                ink[x,y] = v > 175;
                v = Math.Max(0, Math.Min(255, (v-60)*2));
                mask.SetPixel(x,y,Color.FromArgb(v,v,v));
            }
        }
        var pixels = new List<Point>();
        for (int y=top; y<input.Height; y++) {
            for (int x=0; x<width; x++) {
                if (!ink[x,y]) continue;
                pixels.Clear();
                pixels.Add(new Point(x,y));
                ink[x,y] = false;
                int bottom=y;
                for (int i=0;i<pixels.Count;i++) {
                    var p=pixels[i];
                    bottom=Math.Max(bottom,p.Y);
                    for(int a=Math.Max(0,p.X-1);a<=Math.Min(width-1,p.X+1);a++)
                        for(int b=Math.Max(top,p.Y-1);b<=Math.Min(input.Height-1,p.Y+1);b++)
                            if(ink[a,b]) { pixels.Add(new Point(a,b)); ink[a,b]=false; }
                }
                if (bottom-y+1 <= height*0.52) {
                    foreach (var p in pixels)
                        for (int a=Math.Max(0,p.X-1); a<=Math.Min(width-1,p.X+1); a++)
                            mask.SetPixel(a,p.Y,Color.Black);
                }
            }
        }
        return mask;
    }

    // Reject partial readings that do not cover the full printed number.
    public static List<Rectangle> Bands(Bitmap mask) {
        var bands = new List<Rectangle>();
        int left=mask.Width, right=-1, top=0;
        for (int y=0; y<=mask.Height; y++) {
            bool found=false;
            for (int x=0; y<mask.Height && x<mask.Width; x++) {
                if (mask.GetPixel(x,y).G < 135) continue;
                if (right < 0) top=y;
                left=Math.Min(x,left);
                right=Math.Max(x,right);
                found=true;
            }
            if (!found && right>=0) {
                bands.Add(new Rectangle(left,top,right-left+1,y-top));
                left=mask.Width;
                right=-1;
            }
        }
        return bands;
    }
}
