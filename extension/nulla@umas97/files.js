// Nulla — lettura/scrittura file. Usa solo GLib/Gio, quindi funziona sia
// dentro GNOME Shell sia da riga di comando con `gjs -m` (vedi tools/).

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

import {render} from './tokens.js';

const decoder = new TextDecoder();
const encoder = new TextEncoder();

export function readText(file) {
    const [, bytes] = file.load_contents(null);
    return decoder.decode(bytes);
}

export function writeText(file, text) {
    file.replace_contents(encoder.encode(text), null, false,
        Gio.FileCreateFlags.REPLACE_DESTINATION, null);
}

export function ensureDir(dir) {
    try {
        dir.make_directory_with_parents(null);
    } catch (e) {
        if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS))
            throw e;
    }
}

/**
 * Scrive ~/.config/gtk-4.0/nulla.css, importato da gtk.css (riga aggiunta da
 * install.sh, con percorso assoluto: le app snap vedono gtk.css tramite un
 * collegamento nella propria home).
 *
 * Il file contiene entrambe le varianti (la scura dentro @media
 * prefers-color-scheme), così le app seguono il sistema da sole. I pulsanti
 * finestra e le app GTK3 restano quelli del sistema.
 *
 * @param {Gio.File} extDir cartella dell'estensione
 * @param {(dark: boolean) => object} tokensFor valori di computeTokens() per variante
 * @param {boolean} apply false = scrive un file vuoto (tema disattivato per le app)
 */
export function writeGtkFiles(extDir, tokensFor, apply) {
    const dir = Gio.File.new_for_path(
        GLib.build_filenamev([GLib.get_user_config_dir(), 'gtk-4.0']));
    ensureDir(dir);

    let css = '/* Nulla: tema disattivato per le app (impostazione apply-gtk) */\n';
    if (apply) {
        const source = readText(extDir.get_child('theme').get_child('gtk4.css.in'));
        css = `${render(source, tokensFor(false))}\n` +
            `@media (prefers-color-scheme: dark) {\n${render(source, tokensFor(true))}\n}\n`;
    }
    writeText(dir.get_child('nulla.css'), css);
}

// ───────────── VS Code ─────────────

// Accenti di GNOME (libadwaita), usati fuori dalla shell: dentro la shell si
// legge il colore effettivo da St.ThemeContext (vedi extension.js).
export const GNOME_ACCENTS = {
    blue: '#3584e4', teal: '#2190a4', green: '#3a944a', yellow: '#c88800', orange: '#ed5b00',
    red: '#e62d42', pink: '#d56199', purple: '#9141ac', slate: '#6f8396',
};

const VSCODE_THEME_ID = 'nulla.nulla-theme';

/** Cartella dell'estensione tema dentro ~/.vscode/extensions (null se VS Code non c'è). */
function vscodeThemeDir() {
    const root = Gio.File.new_for_path(
        GLib.build_filenamev([GLib.get_home_dir(), '.vscode', 'extensions']));
    if (!root.query_exists(null))
        return null;
    return root.get_child(`${VSCODE_THEME_ID}-1.0.0`);
}

function hexToRgb(hex) {
    const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(hex);
    return m ? m.slice(1).map(v => parseInt(v, 16)) : [53, 132, 228];
}

const rgbToHex = rgb => `#${rgb.map(v => Math.round(v).toString(16).padStart(2, '0')).join('')}`;

/** Varianti dell'accento usate dal modello del tema. */
function accentTokens(hex) {
    const rgb = hexToRgb(hex);
    const [r, g, b] = rgb.map(v => {
        v /= 255;
        return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    return {
        accent: rgbToHex(rgb),
        // Più chiaro: testo e parole chiave leggibili sullo sfondo scuro
        accent_text: rgbToHex(rgb.map(v => v + (255 - v) * 0.35)),
        // Più scuro: lo stesso sullo sfondo chiaro (tema "Nulla Light")
        accent_strong: rgbToHex(rgb.map(v => v * 0.72)),
        accent_fg: luminance > 0.4 ? '#141416' : '#ffffff',
    };
}

/**
 * Scrive (o aggiorna) il tema "Nulla" per VS Code con l'accento indicato.
 * VS Code applica le modifiche al riavvio o con "Ricarica finestra".
 *
 * @returns {boolean} true se il tema è stato scritto
 */
export function writeVscodeTheme(extDir, accentHex) {
    const target = vscodeThemeDir();
    if (!target)
        return false;

    const source = extDir.get_child('theme').get_child('vscode');
    const themes = target.get_child('themes');
    ensureDir(themes);
    source.get_child('package.json').copy(target.get_child('package.json'),
        Gio.FileCopyFlags.OVERWRITE, null, null);

    for (const name of ['nulla-color-theme', 'nulla-light-color-theme']) {
        const json = render(readText(source.get_child(`${name}.json.in`)), accentTokens(accentHex));
        const file = themes.get_child(`${name}.json`);
        // Riscrive solo se cambia: VS Code non deve vedere modifiche inutili.
        if (!file.query_exists(null) || readText(file) !== json)
            writeText(file, json);
    }
    return true;
}
