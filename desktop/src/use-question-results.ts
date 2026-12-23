import {useCallback, useLayoutEffect, useRef, useState} from 'react';
import {invoke} from '@tauri-apps/api/core';
import type {Hit, Results} from './types';

type Search = {text: string; bank_id: string; kind: string; status: string};
type Session = {search: Search; items: Hit[]; after: number; more: boolean; pending: boolean};

export function useQuestionResults(search: Search, revision: number, onResults: (result: Results, initial: boolean) => void) {
  const [state, setState] = useState({items: [] as Hit[], more: true, loading: true, error: ''});
  const session = useRef<Session | null>(null);
  const callback = useRef(onResults);
  const previousSearch = useRef<string | null>(null);
  callback.current = onResults;
  const searchKey = JSON.stringify([search.text, search.bank_id, search.kind, search.status]);
  const loadMore = useCallback(async (silent = false, restoreCount = 0) => {
    const current = session.current;
    if (!current || current.pending || !current.more) return;
    current.pending = true;
    if (!silent) setState(previous => ({...previous, loading: true, error: ''}));
    try {
      const result = await invoke<Results>('search', {query: {...current.search, after_rowid: current.after}});
      if (session.current !== current) return;
      const initial = current.after === 0;
      current.items = current.items.concat(result.items);
      current.after = result.items.at(-1)?.rowid ?? current.after;
      current.more = result.has_more && result.items.length > 0;
      // A revision refresh must keep the already-loaded rows and scroll
      // position alive. Reload enough leading pages to restore the old count
      // before handing the refreshed result to the view.
      if (silent) {
        while (current.items.length < restoreCount && current.more) {
          const next = await invoke<Results>('search', {query: {...current.search, after_rowid: current.after}});
          if (session.current !== current) return;
          current.items = current.items.concat(next.items);
          current.after = next.items.at(-1)?.rowid ?? current.after;
          current.more = next.has_more && next.items.length > 0;
        }
      }
      setState({items: current.items, more: current.more, loading: false, error: ''});
      callback.current({...result, items: current.items, has_more: current.more}, initial);
    } catch (error) {
      if (session.current === current) setState(previous => ({...previous, loading: false, error: String(error)}));
    } finally {
      current.pending = false;
    }
  }, []);

  useLayoutEffect(() => {
    const searchChanged = previousSearch.current !== searchKey;
    previousSearch.current = searchKey;
    const restoreCount = searchChanged ? 0 : state.items.length;
    const current: Session = {search, items: [], after: 0, more: true, pending: false};
    session.current = current;
    if (searchChanged) setState({items: [], more: true, loading: true, error: ''});
    void loadMore(!searchChanged, restoreCount);
    return () => { if (session.current === current) session.current = null; };
  }, [search.text, search.bank_id, search.kind, search.status, revision, loadMore, searchKey]);

  return {...state, loadMore};
}
