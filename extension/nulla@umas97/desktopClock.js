// Nulla — orologio minimal sul desktop (sopra lo sfondo, sotto le finestre).
// La grafica (preset, ora, quadrante) è in clockFace.js; qui posizione e colore.
//
// Il colore del testo si adatta allo sfondo: si legge la luminosità media
// dell'immagine esattamente nella zona coperta dal widget (vedi wallpaper.js)
// e si sceglie testo chiaro o scuro.

import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {DESKTOP_CLOCK_NAME} from './barClock.js';
import {ClockFace} from './clockFace.js';

const MARGIN = 48;
const DARK_TEXT_THRESHOLD = 0.6; // sopra questa luminosità media il testo diventa scuro

function parsePosition(value) {
    if (value === 'center')
        return ['center', 'center'];
    const [row, col] = value.split('-');
    return [row, col];
}

export class DesktopClock {
    constructor(settings, wallpaper) {
        this._settings = settings;
        this._wallpaper = wallpaper;
    }

    enable() {
        this._recolorId = 0;
        this._recolorRect = null; // ultimo rettangolo campionato (si salta se uguale)

        this._face = new ClockFace(this._settings, {onRestyle: () => this._place()});
        this._actor = this._face.actor;
        this._actor.name = DESKTOP_CLOCK_NAME; // la barra lo cerca per sapere se è coperto
        Main.layoutManager._backgroundGroup.add_child(this._actor);

        this._settings.connectObject('changed::clock-position', () => this._place(), this);
        this._unwatch = this._wallpaper.watch(() => this._queueRecolor(true));
        Main.layoutManager.connectObject(
            'monitors-changed', () => this._place(),
            'startup-complete', () => this._place(),
            this);
        global.display.connectObject('workareas-changed', () => this._place(), this);
        this._actor.connectObject(
            'notify::width', () => this._place(),
            'notify::height', () => this._place(),
            this);

        this._place();
    }

    disable() {
        this._unwatch?.();
        this._unwatch = null;
        if (this._recolorId)
            GLib.source_remove(this._recolorId);
        this._recolorId = 0;

        this._settings.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        global.display.disconnectObject(this);

        this._face.destroy();
        this._face = this._actor = null;
    }

    // ───────────── posizione ─────────────

    _place() {
        const layout = Main.layoutManager;
        const monitor = layout.primaryMonitor;
        if (!monitor || !this._actor)
            return;

        const area = layout.getWorkAreaForMonitor(layout.primaryIndex);
        const [row, col] = parsePosition(this._settings.get_string('clock-position'));

        this._face.setAlign(col);

        const [, width] = this._actor.get_preferred_width(-1);
        const [, height] = this._actor.get_preferred_height(width);

        const x = {
            left: area.x + MARGIN,
            center: area.x + (area.width - width) / 2,
            right: area.x + area.width - width - MARGIN,
        }[col];
        const y = {
            top: area.y + MARGIN,
            center: area.y + (area.height - height) / 2,
            bottom: area.y + area.height - height - MARGIN,
        }[row];

        this._actor.set_position(Math.round(x), Math.round(y));
        this._queueRecolor(false);
    }

    // ───────────── colore adattivo ─────────────

    _queueRecolor(resample) {
        if (resample)
            this._recolorRect = null;
        if (this._recolorId)
            return;
        this._recolorId = GLib.idle_add(GLib.PRIORITY_LOW, () => {
            this._recolorId = 0;
            try {
                this._recolor();
            } catch (e) {
                console.warn(`[Nulla] orologio: ${e.message}`);
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _recolor() {
        const [x, y] = this._actor.get_position();
        const [, width] = this._actor.get_preferred_width(-1);
        const [, height] = this._actor.get_preferred_height(width);

        // Il testo cambia larghezza a ogni minuto: si ricampiona solo se la
        // zona coperta cambia in modo apprezzabile o se è cambiato lo sfondo.
        const {width: mw, height: mh} = Main.layoutManager.primaryMonitor;
        const rect = [x, y, width, height].map(v => Math.round(v / 16)).concat(mw, mh);
        if (this._recolorRect?.every((v, i) => v === rect[i]))
            return;
        this._recolorRect = rect;

        const luminance = this._wallpaper.luminance(x, y, width, height);

        if (luminance !== null && luminance > DARK_TEXT_THRESHOLD)
            this._actor.add_style_class_name('nulla-clock-dark');
        else
            this._actor.remove_style_class_name('nulla-clock-dark');
    }
}
