import {Fragment, type ReactNode} from 'react';
import {invoke} from '@tauri-apps/api/core';

const URL_PATTERN = /https?:\/\/[^\s）)】\]，。；;]+/g;

export type LinkPart = {text: string; url?: string};

export function splitLinkText(text: string): LinkPart[] {
  const parts: LinkPart[] = [];
  let cursor = 0;
  for (const match of text.matchAll(URL_PATTERN)) {
    const start = match.index ?? 0;
    let url = match[0];
    while (/[.,;:]+$/.test(url)) url = url.slice(0, -1);
    if (start > cursor) parts.push({text: text.slice(cursor, start)});
    if (url) parts.push({text: url, url});
    cursor = start + url.length;
  }
  if (cursor < text.length) parts.push({text: text.slice(cursor)});
  return parts.length ? parts : [{text}];
}

export function ExternalLink({url, children}: {url: string; children?: ReactNode}) {
  return (
    <a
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
      {children ?? url}
    </a>
  );
}

/** Render plain text with http(s) URLs as links opened in the system browser. */
export function LinkifiedText({text}: {text: string}) {
  return <Fragment>{splitLinkText(text).map((part, index) => part.url
    ? <ExternalLink key={`${index}:${part.url}`} url={part.url}>{part.text}</ExternalLink>
    : <Fragment key={`text-${index}`}>{part.text}</Fragment>)}</Fragment>;
}
