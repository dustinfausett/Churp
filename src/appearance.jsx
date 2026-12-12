import React, {useEffect, useLayoutEffect, useState} from 'react';
import {Moon, Sun, SunMoon} from 'lucide-react';
import {StatusBar, Style} from '@capacitor/status-bar';
import {isNative} from './native/runtime';
import './appearance.css';

const choices = [
  {value: 'light', label: 'Light', Icon: Sun},
  {value: 'auto', label: 'Auto', Icon: SunMoon},
  {value: 'dark', label: 'Dark', Icon: Moon},
];

const textSizes = [
  {value: 'standard', label: 'Standard'},
  {value: 'large', label: 'Large'},
  {value: 'extra-large', label: 'Extra Large'},
];

function savedTextSize(userId) {
  if (!userId) return 'standard';
  try {
    const value = localStorage.getItem(`churp:text-size:${userId}`);
    if (textSizes.some(choice => choice.value === value)) return value;
  } catch {}
  return 'standard';
}

function useTextSize(userId) {
  const [selection, setSelection] = useState(null);
  const size = selection && selection.userId === userId ? selection.size : savedTextSize(userId);
  useLayoutEffect(() => {
    document.documentElement.dataset.textSize = size;
  }, [size]);
  useEffect(() => {
    const key = `churp:text-size:${userId}`;
    function sync(event) {
      if (event.key === key || event.key === null) {
        setSelection({userId, size: savedTextSize(userId)});
      }
    }
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [userId]);
  return {
    size,
    onSelect(value) {
      try {
        localStorage.setItem(`churp:text-size:${userId}`, value);
      } catch {}
      setSelection({userId, size: value});
    },
  };
}

export function TextSizeSwitch({size, onSelect}) {
  return <div className="appearance-switch text-size-switch" role="group" aria-label="Text size">
    {textSizes.map(({value, label}) =>
      <button key={value} type="button" aria-label={`${label} text size`}
        aria-pressed={size === value} title={label} data-text-choice={value}
        onClick={() => onSelect(value)}>
        <span aria-hidden="true">A</span>
      </button>
    )}
  </div>;
}

function savedMode(userId) {
  if (!userId) return 'system';
  try {
    const value = localStorage.getItem(`churp:appearance:${userId}`);
    if (choices.some(choice => choice.value === value)) return value;
  } catch {}
  return 'system';
}

export function useAppearance(userId) {
  const textSize = useTextSize(userId);
  const [selection, setSelection] = useState(null);
  const mode = selection && selection.userId === userId ? selection.mode : savedMode(userId);

  useLayoutEffect(() => {
    const system = window.matchMedia('(prefers-color-scheme: dark)');
    let timer;
    function apply() {
      clearTimeout(timer);
      const now = new Date();
      const daytime = now.getHours() >= 6 && now.getHours() < 18;
      const dark = mode === 'system' ? system.matches : mode === 'auto' ? !daytime : mode === 'dark';
      document.documentElement.dataset.theme = dark ? 'dark' : 'light';
      if (isNative()) StatusBar.setStyle({style: dark ? Style.Dark : Style.Light}).catch(() => {});
      if (mode === 'auto') {
        const next = new Date(now);
        next.setHours(daytime ? 18 : now.getHours() < 6 ? 6 : 30, 0, 0, 0);
        timer = setTimeout(apply, next - now);
      }
    }
    apply();
    system.addEventListener('change', apply);
    window.addEventListener('churp-native-resume', apply);
    document.addEventListener('visibilitychange', apply);
    return () => {
      clearTimeout(timer);
      system.removeEventListener('change', apply);
      window.removeEventListener('churp-native-resume', apply);
      document.removeEventListener('visibilitychange', apply);
    };
  }, [mode]);

  useEffect(() => {
    const sync = event => {
      if (event.key === `churp:appearance:${userId}` || event.key === null) {
        setSelection({userId, mode: savedMode(userId)});
      }
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [userId]);

  return {
    mode,
    textSize,
    onSelect(value) {
      try {
        localStorage.setItem(`churp:appearance:${userId}`, value);
      } catch {}
      setSelection({userId, mode: value});
    },
  };
}

export function AppearanceSwitch({mode, onSelect}) {
  return <div className="appearance-switch" role="group" aria-label="Appearance">
    {choices.map(({value, label, Icon}) =>
      <button key={value} type="button" aria-label={`${label} mode`}
        aria-pressed={mode === value || (mode === 'system' && value === 'auto')}
        title={value === 'auto' ? (mode === 'system' ? 'Following your device. Select Auto for 6 AM to 6 PM light mode.' : 'Light from 6 AM to 6 PM') : `${label} mode`}
        onClick={() => onSelect(value)}>
        <Icon size={18} aria-hidden="true"/>
      </button>
    )}
  </div>;
}
