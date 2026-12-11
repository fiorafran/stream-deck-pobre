// Mapa cerrado de nombres de tecla -> códigos virtuales de Windows.
const VK = {
  CTRL: 0x11, SHIFT: 0x10, ALT: 0x12, WIN: 0x5b,
  ENTER: 0x0d, ESC: 0x1b, TAB: 0x09, SPACE: 0x20, BACKSPACE: 0x08, DELETE: 0x2e, INSERT: 0x2d,
  HOME: 0x24, END: 0x23, PGUP: 0x21, PGDN: 0x22, UP: 0x26, DOWN: 0x28, LEFT: 0x25, RIGHT: 0x27,
  PRTSC: 0x2c, CAPSLOCK: 0x14, PAUSE: 0x13,
  VOLUP: 0xaf, VOLDOWN: 0xae, MUTE: 0xad, PLAYPAUSE: 0xb3, NEXT: 0xb0, PREV: 0xb1, STOP: 0xb2,
  MINUS: 0xbd, PLUS: 0xbb, COMMA: 0xbc, PERIOD: 0xbe,
};
for (let i = 0; i < 26; i++) VK[String.fromCharCode(65 + i)] = 65 + i;
for (let i = 0; i <= 9; i++) VK[String(i)] = 48 + i;
for (let i = 1; i <= 24; i++) VK[`F${i}`] = 0x6f + i;
for (let i = 0; i <= 9; i++) VK[`NUM${i}`] = 0x60 + i;

export const KEY_NAMES = Object.keys(VK);

export function toVks(keys) {
  if (!Array.isArray(keys) || keys.length < 1 || keys.length > 6) throw new Error('Combinación de 1 a 6 teclas');
  return keys.map((k) => {
    const v = VK[String(k).toUpperCase()];
    if (!v) throw new Error(`Tecla no permitida: ${k}`);
    return v;
  });
}
