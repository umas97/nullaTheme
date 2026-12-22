// Nulla — luminosità dello sfondo del desktop in una zona dello schermo, tenendo
// conto di come GNOME ritaglia/scala l'immagine. La usano l'orologio (testo
// chiaro o scuro) e la barra superiore (tinta minima per restare leggibile).

import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const SAMPLE_SIZE = 512;         // lato massimo dell'immagine ridotta usata per il campionamento

export class Wallpaper {
    constructor() {
        this._interface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._background = new Gio.Settings({schema_id: 'org.gnome.desktop.background'});
        this._image = null;     // {uri, pixels, stride, channels, iw, ih, width, height}
        this._loading = null;   // {uri, cancellable} della lettura in corso
        this._listeners = new Set();

        // Chiaro/scuro: l'immagine si ricarica solo se cambia davvero (vedi _load).
        this._interface.connectObject('changed::color-scheme', () => this._notify(), this);
        this._background.connectObject('changed', () => {
            this._image = null;
            this._notify();
        }, this);
    }

    destroy() {
        this._loading?.cancellable.cancel();
        this._loading = null;
        this._listeners.clear();
        this._interface.disconnectObject(this);
        this._background.disconnectObject(this);
        this._interface = this._background = this._image = null;
    }

    /** Avvisa quando lo sfondo cambia o finisce di caricarsi. Restituisce la funzione per smettere. */
    watch(callback) {
        this._listeners.add(callback);
        return () => this._listeners.delete(callback);
    }

    _notify() {
        for (const callback of [...this._listeners])
            callback();
    }

    _load() {
        const dark = this._interface.get_string('color-scheme') === 'prefer-dark';
        const uri = this._background.get_string(dark ? 'picture-uri-dark' : 'picture-uri');
        const options = this._background.get_string('picture-options');
        if (!uri || options === 'none')
            return null;

        // Lo sfondo cambia solo con le impostazioni (che svuotano la cache):
        // niente I/O a ogni ridisposizione.
        if (this._image?.uri === uri)
            return this._image;

        const file = Gio.File.new_for_uri(uri);
        const path = file.get_path();
        if (!path || path.endsWith('.xml') || this._loading?.uri === uri)
            return null;

        // Decodifica in background: un'immagine 4K bloccherebbe la shell per
        // decine di millisecondi. A lettura finita si avvisa chi lo usa.
        this._loading?.cancellable.cancel();
        const cancellable = new Gio.Cancellable();
        const loading = this._loading = {uri, cancellable};
        const done = (image, error) => {
            if (this._loading !== loading)
                return;
            this._loading = null;
            if (error) {
                if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                    console.warn(`[Nulla] sfondo: ${error.message}`);
                return;
            }
            this._image = image;
            this._notify();
        };

        GdkPixbuf.Pixbuf.get_file_info_async(path, cancellable, (_o, infoRes) => {
            try {
                const [, width, height] = GdkPixbuf.Pixbuf.get_file_info_finish(infoRes);
                file.read_async(GLib.PRIORITY_LOW, cancellable, (_f, readRes) => {
                    try {
                        const stream = file.read_finish(readRes);
                        GdkPixbuf.Pixbuf.new_from_stream_at_scale_async(stream, SAMPLE_SIZE, SAMPLE_SIZE,
                            true, cancellable, (_s, pixRes) => {
                                try {
                                    const pixbuf = GdkPixbuf.Pixbuf.new_from_stream_finish(pixRes);
                                    stream.close(null);
                                    // get_pixels() copia l'intero buffer: lo si fa una volta sola.
                                    done({
                                        uri, width, height,
                                        pixels: pixbuf.get_pixels(),
                                        stride: pixbuf.get_rowstride(),
                                        channels: pixbuf.get_n_channels(),
                                        iw: pixbuf.get_width(),
                                        ih: pixbuf.get_height(),
                                    });
                                } catch (e) {
                                    done(null, e);
                                }
                            });
                    } catch (e) {
                        done(null, e);
                    }
                });
            } catch (e) {
                done(null, e);
            }
        });
        return null;
    }

    /**
     * Luminosità media 0..1 dello sfondo nel rettangolo (coordinate dello schermo);
     * null se non si conosce (ancora): in quel caso watch() avvisa a lettura finita.
     */
    luminance(x, y, w, h) {
        const monitor = Main.layoutManager.primaryMonitor;
        const options = this._background.get_string('picture-options');

        if (options === 'none') {
            const color = this._background.get_string('primary-color');
            const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(color);
            if (!m)
                return null;
            const [r, g, b] = m.slice(1).map(v => parseInt(v, 16) / 255);
            return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        }

        const image = this._load();
        if (!image || !monitor)
            return null;

        const {pixels, stride, channels, iw, ih} = image;
        const mw = monitor.width;
        const mh = monitor.height;

        // Come GNOME dispone l'immagine sul monitor: scala (sx, sy) e scostamento (ox, oy).
        let sx, sy;
        switch (options) {
        case 'stretched':
            [sx, sy] = [mw / iw, mh / ih];
            break;
        case 'scaled': {
            const s = Math.min(mw / iw, mh / ih);
            [sx, sy] = [s, s];
            break;
        }
        case 'centered':
        case 'wallpaper': {
            const s = image.width / iw; // dimensione originale
            [sx, sy] = [s, s];
            break;
        }
        default: { // zoom, spanned
            const s = Math.max(mw / iw, mh / ih);
            [sx, sy] = [s, s];
        }
        }
        const ox = (mw - iw * sx) / 2;
        const oy = (mh - ih * sy) / 2;

        const clampX = v => Math.min(iw - 1, Math.max(0, Math.round(v)));
        const clampY = v => Math.min(ih - 1, Math.max(0, Math.round(v)));
        const x0 = clampX((x - monitor.x - ox) / sx);
        const x1 = clampX((x + w - monitor.x - ox) / sx);
        const y0 = clampY((y - monitor.y - oy) / sy);
        const y1 = clampY((y + h - monitor.y - oy) / sy);

        const step = Math.max(1, Math.floor(Math.sqrt(((x1 - x0 + 1) * (y1 - y0 + 1)) / 4000)));

        let sum = 0;
        let count = 0;
        for (let py = y0; py <= y1; py += step) {
            for (let px = x0; px <= x1; px += step) {
                const i = py * stride + px * channels;
                sum += (0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2]) / 255;
                count++;
            }
        }
        return count ? sum / count : null;
    }
}
