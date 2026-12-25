import {useEffect, useMemo, useRef, useState, type ReactNode} from 'react';
import {
  AlertCircle, ArrowLeft, BookOpen, Check, ChevronDown, Download, FilePlus2, Layers, Loader2,
  ListChecks, RefreshCw, Search, ShieldCheck, UserRound, X,
} from 'lucide-react';
import type {CloudManifest} from '../../desktop/shared/sync';
import {answerPresentation} from '../../desktop/shared/answer-presentation';
import {displayTime, recordedTime} from '../../desktop/shared/intake';
import {hasWordExportPermission} from '../../desktop/shared/export-permission';
import {matchRanges} from '../../desktop/src/search-presentation';
import {CanvasText, type CanvasTextPart} from './CanvasText';
import {
  answerText, queryTerms, snippet, typeNames, type Question,
} from '../../miniprogram/miniprogram/core/search';
import {fetchCatalog, loadBank, type LoadedBank, type LoadStage} from './bank';
import {AuthDialog} from './AuthDialog';
import {AccountPanel} from './AccountPanel';
import {AdminPanel} from './AdminPanel';
import {ExportDialog} from './ExportDialog';
import {IntakeDialog} from './IntakeDialog';
import {PendingAnswersDialog} from './PendingAnswersDialog';
import {canManageMaintainers, currentAccess, restoreSession, subscribeAccess, type Access} from './session';

const SAVED_BANK = 'qbank-web-bank-v1';
const statusLabels: Record<string, string> = {verified: '已核对', unreviewed: '未核对', needs_review: '此答案仅供参考'};
const DIALOG_EXIT_MS = 180;
const exitDelay = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : DIALOG_EXIT_MS;
const savedQuery = new URLSearchParams(window.location.search).get('q') || '';
const savedBank = new URLSearchParams(window.location.search).get('bank') || '';
type Dialog = 'auth' | 'account' | 'admin' | 'intake' | 'export' | 'pending';

const stageLabels: Record<LoadStage, string> = {
  verify: '正在验证浏览器',
  cache: '正在读取本地缓存',
  download: '正在下载云端题库',
  index: '正在建立搜索索引',
};

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function answerOf(question: Question): string {
  return answerText(question);
}

function sourceNodes(source: string): ReactNode[] {
  const parts: ReactNode[] = [];
  const pattern = /https?:\/\/[^\s）)】\]，。；;]+/g;
  let position = 0;
  for (const match of source.matchAll(pattern)) {
    const start = match.index || 0;
    if (start > position) parts.push(source.slice(position, start));
    parts.push(<a key={`${start}-${match[0]}`} href={match[0]} target="_blank" rel="noreferrer noopener">{match[0]}</a>);
    position = start + match[0].length;
  }
  if (position < source.length) parts.push(source.slice(position));
  return parts;
}

function textParts(text: string, terms: string[]): CanvasTextPart[] {
  const ranges = matchRanges(text, terms);
  if (!ranges.length) return [{text}];
  const parts: CanvasTextPart[] = [];
  let position = 0;
  ranges.forEach(range => {
    if (range.start > position) parts.push({text: text.slice(position, range.start)});
    parts.push({text: text.slice(range.start, range.end), color: range.termIndex % 6});
    position = range.end;
  });
  if (position < text.length) parts.push({text: text.slice(position)});
  return parts;
}

export default function App() {
  const [catalog, setCatalog] = useState<CloudManifest[]>([]);
  const [catalogError, setCatalogError] = useState('');
  const [reloadNonce, setReloadNonce] = useState(0);
  const [bankId, setBankId] = useState('');
  const [loaded, setLoaded] = useState<LoadedBank>();
  const [loadStage, setLoadStage] = useState<LoadStage>('cache');
  const [bankError, setBankError] = useState('');
  const [query, setQuery] = useState(savedQuery);
  const [results, setResults] = useState<number[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [selected, setSelected] = useState<number | null>(null);
  const [detailClosing, setDetailClosing] = useState(false);
  const [visible, setVisible] = useState(72);
  const [elapsed, setElapsed] = useState(0);
  const [access, setAccess] = useState<Access | undefined>();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [dialogClosing, setDialogClosing] = useState(false);
  const [uploadExclusive, setUploadExclusive] = useState(false);
  const [afterLogin, setAfterLogin] = useState<'intake' | null>(null);
  const [showAnswer, setShowAnswer] = useState(true);
  const [notice, setNotice] = useState('');
  const searchInput = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const loadMore = useRef<HTMLDivElement>(null);
  const detail = useRef<HTMLElement>(null);
  const dialogTimer = useRef<number | undefined>(undefined);
  const detailTimer = useRef<number | undefined>(undefined);

  const manifest = catalog.find(item => item.bank_id === bankId);

  function closeDialog(next: Dialog | null = null) {
    if (!dialog || dialogClosing) return;
    setDialogClosing(true);
    window.clearTimeout(dialogTimer.current);
    dialogTimer.current = window.setTimeout(() => {
      setDialog(next);
      setDialogClosing(false);
      setUploadExclusive(false);
    }, exitDelay());
  }

  function closeDetail() {
    if (selected === null || detailClosing) return;
    if (window.matchMedia('(min-width: 901px)').matches) {
      setSelected(null);
      return;
    }
    setDetailClosing(true);
    window.clearTimeout(detailTimer.current);
    detailTimer.current = window.setTimeout(() => {
      setSelected(null);
      setDetailClosing(false);
    }, exitDelay());
  }

  useEffect(() => {
    const unsubscribe = subscribeAccess(() => setAccess(currentAccess()));
    void restoreSession();
    return unsubscribe;
  }, []);

  useEffect(() => () => {
    window.clearTimeout(dialogTimer.current);
    window.clearTimeout(detailTimer.current);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setCatalogError('');
    fetchCatalog().then(items => {
      if (cancelled) return;
      setCatalog(items);
      const remembered = localStorage.getItem(SAVED_BANK) || '';
      const requested = items.some(item => item.bank_id === savedBank) ? savedBank
        : items.some(item => item.bank_id === remembered) ? remembered : items[0]?.bank_id || '';
      setBankId(current => current || requested);
    }).catch(error => {
      if (!cancelled) setCatalogError(errorText(error));
    });
    return () => {
      cancelled = true;
    };
  }, [reloadNonce]);

  useEffect(() => {
    if (!manifest) {
      setLoaded(undefined);
      return;
    }
    let cancelled = false;
    setLoaded(undefined);
    setBankError('');
    setSearchError('');
    setLoadStage('cache');
    loadBank(manifest, stage => {
      if (!cancelled) setLoadStage(stage);
    }).then(result => {
      if (!cancelled) setLoaded(result);
    }).catch(error => {
      if (!cancelled) setBankError(errorText(error));
    });
    return () => {
      cancelled = true;
    };
  }, [manifest, reloadNonce]);

  useEffect(() => {
    if (bankId) {
      try {
        localStorage.setItem(SAVED_BANK, bankId);
      } catch {
        // A blocked storage area only forgets the selected bank.
      }
      const url = new URL(window.location.href);
      url.searchParams.set('bank', bankId);
      if (query) url.searchParams.set('q', query);
      else url.searchParams.delete('q');
      window.history.replaceState(null, '', url);
    }
  }, [bankId, query]);

  useEffect(() => {
    if (!loaded) {
      setResults([]);
      return;
    }
    let cancelled = false;
    let terms: string[] = [];
    try {
      terms = queryTerms(query);
      setSearchError('');
    } catch (error) {
      setSearchError(errorText(error));
      setResults([]);
      setSelected(null);
      setSearching(false);
      return;
    }
    setSearching(true);
    const started = performance.now();
    const timer = window.setTimeout(() => {
      loaded.bank.search(query).then(ids => {
        if (cancelled || ids === null) return;
        setResults(ids);
        setElapsed(performance.now() - started);
        setVisible(72);
        // Phones open on the result list; choosing a question is an explicit
        // action. Wide screens can show the first answer immediately.
        const wide = window.matchMedia('(min-width: 901px)').matches;
        setSelected(current => current !== null && ids.includes(current) ? current : wide ? ids[0] ?? null : null);
      }).catch(error => {
        if (!cancelled) setSearchError(errorText(error));
      }).finally(() => {
        if (!cancelled) setSearching(false);
      });
    }, 120);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      loaded.bank.cancel();
    };
  }, [loaded, query]);

  useEffect(() => {
    const target = loadMore.current;
    const root = target?.closest('.result-pane');
    if (!target || !root || visible >= results.length) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        setVisible(value => Math.min(results.length, value + 96));
      }
    }, {root, rootMargin: '0px 0px 600px 0px', threshold: 0});
    observer.observe(target);
    return () => observer.disconnect();
  }, [visible, results.length]);

  useEffect(() => {
    const handle = (event: KeyboardEvent) => {
      // The web reader intentionally disables keyboard focus traversal; use
      // pointer/touch navigation instead. This also keeps focus from moving
      // into the canvas-rendered question body.
      if (event.key === 'Tab') {
        event.preventDefault();
        return;
      }
      if (uploadExclusive) {
        if (event.key === 'Escape' || event.key === '/' || ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k')) {
          event.preventDefault();
        }
        return;
      }
      if (dialogClosing) return;
      const target = event.target as HTMLElement | null;
      const typing = target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA';
      if ((event.key === '/' || ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k')) && !typing) {
        event.preventDefault();
        searchInput.current?.focus();
      }
      if (event.key === 'Escape' && dialog) {
        event.preventDefault();
        closeDialog();
      }
    };
    window.addEventListener('keydown', handle);
    return () => window.removeEventListener('keydown', handle);
  }, [dialog, uploadExclusive, dialogClosing]);

  useEffect(() => {
    if (dialog !== 'intake') setUploadExclusive(false);
  }, [dialog]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), 3600);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    const isProtected = (target: EventTarget | null) => target instanceof Element && !!target.closest('.question, .result-list');
    const selectionProtected = () => {
      const node = window.getSelection()?.anchorNode;
      if (!node) return false;
      const element = node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement;
      return !!element?.closest('.question, .result-list');
    };
    const blockCopy = (event: ClipboardEvent) => {
      if (!isProtected(event.target) && !selectionProtected()) return;
      event.preventDefault();
      setNotice('题目内容受保护，禁止复制或批量抓取');
    };
    const blockContext = (event: MouseEvent) => {
      if (!isProtected(event.target)) return;
      event.preventDefault();
    };
    const blockKeys = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || !['c', 's', 'p', 'u'].includes(event.key.toLowerCase())) return;
      if (!isProtected(event.target) && !selectionProtected()) return;
      event.preventDefault();
      setNotice('题目内容受保护，禁止复制、保存或打印');
    };
    document.addEventListener('copy', blockCopy);
    document.addEventListener('cut', blockCopy);
    document.addEventListener('contextmenu', blockContext);
    document.addEventListener('keydown', blockKeys);
    return () => {
      document.removeEventListener('copy', blockCopy);
      document.removeEventListener('cut', blockCopy);
      document.removeEventListener('contextmenu', blockContext);
      document.removeEventListener('keydown', blockKeys);
    };
  }, []);

  useEffect(() => {
    if (selected !== null) detail.current?.scrollTo({top: 0});
  }, [selected]);

  const terms = useMemo(() => {
    try {
      return queryTerms(query);
    } catch {
      return [];
    }
  }, [query]);

  const rows = useMemo(() => {
    if (!loaded) return [];
    return results.slice(0, visible).map(id => {
      const question = loaded.bank.question(id);
      return {id, question, parts: snippet(question, terms)};
    });
  }, [loaded, results, visible, terms]);

  const question = useMemo(() => {
    if (loaded && selected !== null) {
      try {
        return loaded.bank.question(selected);
      } catch {
        return null;
      }
    }
    return null;
  }, [loaded, selected]);

  const presentation = useMemo(() => question ? answerPresentation(question) : null, [question]);
  const questionBank = catalog.find(item => item.bank_id === bankId);

  function chooseBank(id: string) {
    setBankId(id);
    setSelected(null);
    setQuery('');
    list.current?.scrollTo({top: 0});
  }

  function startIntake() {
    if (!access) {
      setAfterLogin('intake');
      setDialog('auth');
      return;
    }
    setDialog('intake');
  }

  const accountLabel = access?.real_name || access?.nickname || '';
  const canExport = !!access && hasWordExportPermission(access);
  const canReview = !!access && canManageMaintainers(access);

  return <div className={`workbench ${question ? 'has-detail' : ''}`}>
    <header className="topbar">
      <a className="brand" href="/" aria-label="题库网页版首页">
        <span className="brand-seal">题</span>
        <span className="brand-words"><b>题库</b><small>网页版</small></span>
      </a>

      <label className="bank-picker">
        <Layers size={16}/>
        <select aria-label="切换云端题库" value={bankId} onChange={event => chooseBank(event.target.value)} disabled={!catalog.length}>
          {catalog.map(item => <option key={item.bank_id} value={item.bank_id}>{item.name}</option>)}
          {!catalog.length && <option value="">正在读取云端目录</option>}
        </select>
        <ChevronDown size={15}/>
      </label>

      <div className="search-field">
        <Search size={19}/>
        <input ref={searchInput} value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索题干、选项、标签或编号…" aria-label="搜索题目" enterKeyHint="search" autoComplete="off" spellCheck={false} onKeyDown={event => {
          if (event.key === 'Enter' && results.length) setSelected(results[0]);
        }}/>
        {query ? <button type="button" className="clear-search" aria-label="清空搜索" onClick={() => { setQuery(''); searchInput.current?.focus(); }}><X size={16}/></button> : <kbd>/</kbd>}
      </div>

      <div className="topbar-actions">
        {canReview && <button type="button" className="topbar-pending" onClick={() => setDialog('pending')} aria-label="待审核答案"><ListChecks size={17}/><span>待审核</span></button>}
        {canExport && <button type="button" className="topbar-export" onClick={() => setDialog('export')} aria-label="导出题目"><Download size={17}/><span>导出</span></button>}
        <button type="button" className="topbar-intake" onClick={startIntake} aria-label="录题"><FilePlus2 size={17}/><span>录题</span></button>
        {access && canManageMaintainers(access) && <button type="button" className="topbar-icon" title="权限管理" aria-label="权限管理" onClick={() => setDialog('admin')}><ShieldCheck size={19}/></button>}
        <button type="button" className={`account-button ${access ? '' : 'guest'}`} onClick={() => { setAfterLogin(null); setDialog(access ? 'account' : 'auth'); }} aria-label={access ? '账号与权限' : '登录或注册'}>
          {access ? <span className="account-avatar">{Array.from(accountLabel || '题')[0]}</span> : <UserRound size={18}/>}
          <span>{access ? accountLabel : '登录'}</span>
        </button>
      </div>
    </header>

    <div className="workbench-body">
      <aside className="result-pane" aria-label="搜索结果">
        <div className="result-meta">
          <div>
            {questionBank ? <>
              <span className="result-bank">{questionBank.name}</span>
              <span className="result-version">{questionBank.release_version_label || `v${questionBank.release_version}`}</span>
            </> : <span className="result-bank">云端题库</span>}
          </div>
          <span className="result-count">{searching ? '正在查找…' : `${results.length.toLocaleString()} 题`}{elapsed > 0 && !searching ? ` · ${elapsed.toFixed(0)} ms` : ''}</span>
        </div>

        {catalogError ? <div className="pane-state error-state" role="alert">
          <AlertCircle size={26}/>
          <h2>无法读取云端题库</h2>
          <p>{catalogError}</p>
          <button type="button" onClick={() => setReloadNonce(nonce => nonce + 1)}><RefreshCw size={16}/>重新连接</button>
        </div> : bankError ? <div className="pane-state error-state" role="alert">
          <AlertCircle size={26}/>
          <h2>题库加载失败</h2>
          <p>{bankError}</p>
          <button type="button" onClick={() => setReloadNonce(nonce => nonce + 1)}><RefreshCw size={16}/>重试</button>
        </div> : !loaded ? <div className="pane-state loading-state" role="status">
          <Loader2 size={26} className="spin"/>
          <h2>{stageLabels[loadStage]}</h2>
          <p>首次打开需要下载当前正式快照；之后会复用本机缓存。</p>
        </div> : searchError ? <div className="pane-state error-state" role="alert">
          <AlertCircle size={26}/>
          <h2>搜索条件无效</h2>
          <p>{searchError}</p>
        </div> : results.length === 0 ? <div className="pane-state empty-state">
          <BookOpen size={30}/>
          <h2>{query ? '没有找到匹配的题目' : '这个题库还没有正式题目'}</h2>
          <p>{query ? '试试题干里的短词，或减少关键词；多个词用空格分隔。' : '等待维护者发布正式版本后再来。'}</p>
        </div> : <div className="result-list" ref={list}>
          {rows.map((row, index) => <button key={row.id} type="button" className={`result-row ${selected === row.id ? 'selected' : ''}`} aria-current={selected === row.id ? 'true' : undefined} onClick={() => { setSelected(row.id); if (window.innerWidth <= 900) list.current?.scrollTo({top: 0}); }}>
            <span className="row-index">{String(index + 1).padStart(2, '0')}</span>
            <span className="row-main">
              <span className="row-top">
                <span className={`type-chip ${row.question.type}`}>{typeNames[row.question.type] || row.question.type}</span>
                {row.question.external_id && <span className="row-number">{row.question.external_id}</span>}
                {row.question.status === 'needs_review' && <span className="row-review">此答案仅供参考</span>}
              </span>
              <span className="row-snippet"><CanvasText parts={row.parts} className="row-snippet-canvas" ariaLabel="题目摘要" maxLines={3} lazy/></span>
              <span className="row-answer"><span>答案</span><CanvasText parts={[{text: answerOf(row.question)}]} className="row-answer-canvas" ariaLabel="答案" maxLines={1} lazy/></span>
            </span>
          </button>)}
          {visible < results.length && <div className="load-more-sentinel" ref={loadMore} role="status">
            <Loader2 size={16} className="spin"/>继续下滑加载更多 · 已显示 {visible.toLocaleString()} / {results.length.toLocaleString()} 题
          </div>}
        </div>}
      </aside>

      <main ref={detail} className={`detail-pane ${detailClosing ? 'is-closing' : ''}`} aria-label="题目详情">
        {question ? <>
          <div className="detail-top">
            <button type="button" className="back-button" aria-label="返回结果列表" onClick={closeDetail}><ArrowLeft size={18}/>结果</button>
            <span className={`type-chip ${question.type}`}>{typeNames[question.type] || question.type}</span>
            <span className="detail-id">{question.external_id || '云端正式题目'}</span>
            <span className="detail-spacer"/>
          </div>
          <article className="question" key={question.question_id}>
            <span className="question-watermark" aria-hidden="true">{accountLabel || '访客'} · 禁止抓取</span>
            <header className="question-head">
              <p className="question-kicker">{questionBank?.name}{question.chapter ? ` / ${question.chapter}` : ''}</p>
              <h1><CanvasText parts={textParts(question.stem, terms)} className="canvas-stem" ariaLabel="题干" linkify/></h1>
            </header>

            {question.options.length > 0 && <div className="options">
              {question.options.map(option => {
                const correct = Array.isArray(question.answer) && question.answer.includes(option.key);
                return <div key={option.key} className={`option ${showAnswer && correct ? 'correct' : ''}`}>
                  <span className="option-key">{option.key}</span>
                  <span className="option-text"><CanvasText parts={textParts(option.content, terms)} className="canvas-option" ariaLabel="选项" linkify/></span>
                  {showAnswer && correct && <Check size={17} className="option-check"/>}
                </div>;
              })}
            </div>}

            <section className="answer-block" aria-label="参考答案">
              <div className="answer-head">
                <span>参考答案<small className={`answer-status ${question.status}`}>{statusLabels[question.status] || question.status}</small></span>
                <button type="button" onClick={() => setShowAnswer(value => !value)}>{showAnswer ? '收起' : '显示答案'}</button>
              </div>
              {showAnswer && <div className="answer-value"><CanvasText parts={[{text: answerOf(question)}]} className="canvas-answer" ariaLabel="参考答案" linkify/></div>}
            </section>

            {presentation?.body && <section className="explanation">
              <h2>解析</h2>
              <CanvasText parts={textParts(presentation.body, terms)} className="canvas-explanation" ariaLabel="答案解析" linkify/>
            </section>}

            {presentation?.sources.length ? <section className="sources">
              <h2>来源</h2>
              {presentation.sources.map((source, index) => <p key={index}>{sourceNodes(source)}</p>)}
            </section> : null}

            <footer className="question-meta">
              <span>录入时间 <b>{displayTime(recordedTime(question))}</b></span>
              <span>修订 <b>{question.base_revision}</b></span>
              {question.tags.length > 0 && <span>标签 <b>{question.tags.join(' / ')}</b></span>}
              {typeof question.applicable_version === 'string' && question.applicable_version
                ? <span>适用版本 <b>{question.applicable_version}</b></span> : null}
            </footer>
          </article>
        </> : <div className="detail-empty">
          <BookOpen size={44}/>
          <h2>{loaded ? '从左侧选择一道题' : '正在准备题库'}</h2>
          <p>{loaded ? '题干、选项、答案和解析会显示在这里。' : '首次加载会下载正式快照并建立本机搜索索引。'}</p>
        </div>}
      </main>
    </div>

    <footer className="statusbar">
      <span>{access ? `已登录：${accountLabel}` : '未登录也可以搜题'}</span>
      <span>{questionBank ? `${questionBank.question_count.toLocaleString()} 道正式题目 · ${questionBank.release_version_label || `v${questionBank.release_version}`}` : '云端正式题库'}</span>
    </footer>

    {notice && <div className="toast" role="status">{notice}</div>}

    {dialog === 'auth' && <AuthDialog open closing={dialogClosing} catalog={catalog} onClose={() => { setAfterLogin(null); closeDialog(); }} onDone={() => {
      const next = afterLogin;
      setAfterLogin(null);
      setAccess(currentAccess());
      closeDialog(next || 'account');
    }}/>}

    {dialog === 'account' && <AccountPanel closing={dialogClosing} access={access} catalog={catalog} onClose={() => closeDialog()} onLogin={() => { setAfterLogin(null); closeDialog('auth'); }} onAdmin={() => closeDialog('admin')} onChanged={() => {
      setAccess(currentAccess());
    }}/>}

    {dialog === 'admin' && <AdminPanel closing={dialogClosing} access={access} catalog={catalog} onClose={() => closeDialog()} onChanged={() => setAccess(currentAccess())}/>}

    {dialog === 'pending' && canReview && <PendingAnswersDialog closing={dialogClosing} banks={catalog.map(bank => ({bank_id: bank.bank_id, name: bank.name}))} currentBankId={bankId} onClose={() => closeDialog()} onResolved={resolvedBankId => { if (resolvedBankId === bankId) setReloadNonce(nonce => nonce + 1); }} />}

    {dialog === 'export' && canExport && <ExportDialog closing={dialogClosing} catalog={catalog} currentBankId={bankId} onClose={() => closeDialog()} />}

    {dialog === 'intake' && <IntakeDialog closing={dialogClosing} access={access} catalog={catalog} currentBankId={bankId} onExclusiveChange={setUploadExclusive} onOpenPendingReview={() => closeDialog('pending')} onClose={() => { setUploadExclusive(false); closeDialog(); }} onUploaded={() => {
      setNotice('上传完成，题库已更新');
      setReloadNonce(nonce => nonce + 1);
    }}/>}
  </div>;
}
