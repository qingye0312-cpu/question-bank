import {Fragment} from 'react';
import {invoke} from '@tauri-apps/api/core';

const URL_PATTERN = /https?:\/\/[^\s）)】\]，。；;]+/g;

/** Render plain text with http(s) URLs as links opened in the system browser. */
export function LinkifiedText({text}: {text: string}) {
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  for (const match of text.matchAll(URL_PATTERN)) {
    const start = match.index ?? 0;
    let url = match[0];
    while (/[.,;:]+$/.test(url)) url = url.slice(0, -1);
    const end = start + url.length;
    if (start > cursor) parts.push(text.slice(cursor, start));
    parts.push(
      <a
        key={`${start}:${url}`}
        className="external-link"
        href={url}
        target="_blank"
        rel="noreferrer noopener"
        title="在浏览器中打开"
        onClick={event => {
          event.preventDefault();
          event.stopPropagation();
          void invoke('open_external', {url}).catch(error => console.error('open_external failed', error));
        }}
      >
        {url}
      </a>,
    );
    cursor = end;
  }
  if (cursor < text.length) parts.push(text.slice(cursor));
  return <Fragment>{parts}</Fragment>;
}
