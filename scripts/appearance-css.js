import {sep} from 'node:path';

const sourceDirectory = `${sep}src${sep}`;
const artworkOrColor = /url\([^)]*\)|light-dark\([^)]*\)|#[\da-f]{8}\b|#[\da-f]{6}\b|#[\da-f]{4}\b|#[\da-f]{3}\b|\b(?:white|black)\b/gi;
const surfaceVariables = new Set(['--cream', '--churp-brown', '--churp-blue', '--churp-gold', '--egg-fill', '--egg-light', '--egg-spot']);

function darkColor(color, role) {
  const hex = color === 'white' ? 'fff' : color === 'black' ? '000' : color.slice(1);
  const channels = (hex.length <= 4 ? [...hex].map(digit => digit.repeat(2)).join('') : hex).match(/../g);
  const [red, green, blue] = channels.slice(0, 3).map(channel => parseInt(channel, 16) / 255);
  const high = Math.max(red, green, blue), low = Math.min(red, green, blue);
  const range = high - low, lightness = (high + low) / 2;
  const saturation = range ? range / (1 - Math.abs(2 * lightness - 1)) : 0;
  const hue = !range ? 95 : 60 * (high === red ? (green - blue) / range
    : high === green ? 2 + (blue - red) / range : 4 + (red - green) / range);
  const pale = lightness > .68;
  const darkLightness = role === 'text' ? (pale ? .96 : .77 + (.68 - lightness) * .18)
    : role === 'border' ? (pale ? .25 + (1 - lightness) * .36 : .37 + lightness * .14)
    : pale ? .12 + (1 - lightness) * .42 : .25 + lightness * .28;
  const darkSaturation = role === 'text' ? saturation * .75 : .1 + saturation * .4;
  const alpha = channels[3] ? ` / ${+(parseInt(channels[3], 16) / 255).toFixed(3)}` : '';
  return `hsl(${Math.round((hue + 360) % 360)} ${Math.round(darkSaturation * 100)}% ${Math.round(darkLightness * 100)}%${alpha})`;
}

export default function appearanceCss() {
  return {
    postcssPlugin: 'churp-appearance',
    Once(root, {postcss}) {
      const file = root.source?.input.file;
      if (!file?.includes(sourceDirectory) || file.endsWith(`${sep}appearance.css`)) return;
      const palette = new Map();
      root.walkDecls(declaration => {
        const {prop} = declaration;
        if (['font-size', 'line-height', 'font'].includes(prop)) {
          declaration.value = declaration.value.replace(/\b(\d*\.?\d+px)\b/g, 'calc($1 * var(--churp-text-scale, 1))');
        }
        const role = /^(?:background|box-shadow|text-shadow)/.test(prop) ? 'surface'
          : /^(?:border|outline)/.test(prop) || /(?:^--border$|-border$)/.test(prop) ? 'border'
          : surfaceVariables.has(prop) ? 'surface'
          : /^(?:color|fill|stroke|accent-color|caret-color|text-decoration|--)/.test(prop) ? 'text' : null;
        if (!role) return;
        declaration.value = declaration.value.replace(artworkOrColor, color => {
          if (color.includes('(')) return color;
          const literal = color.toLowerCase();
          const token = `--churp-${role}-${literal.replace('#', '')}`;
          palette.set(token, darkColor(literal, role));
          return `var(${token},${color})`;
        });
      });
      if (!palette.size) return;
      const dark = postcss.rule({selector: ':root[data-theme="dark"]', source: root.source});
      for (const [prop, value] of palette) dark.append({prop, value});
      root.append(dark);
    },
  };
}
