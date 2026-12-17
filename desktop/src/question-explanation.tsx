import {useMemo} from 'react';
import {answerPresentation} from '../shared/answer-presentation';
import type {Question} from './types';
import {FormulaText} from './formula';
import {LinkifiedText} from './external-link';

export function QuestionExplanation({question, className = '', showStatus = true}: {question: Question; className?: string; showStatus?: boolean}) {
  const {body, sources, needsReview} = useMemo(() => answerPresentation(question), [question]);
  return <div className={`question-explanation ${className}`}>
    {(body || needsReview) && <div className="explanation-heading"><span>解析</span>{showStatus && needsReview && <small className="answer-review-status">此答案仅供参考</small>}</div>}
    {body && <p className="explanation-text"><FormulaText text={body} linkify/></p>}
    <details key={`${question.question_id}:${question.base_revision}`} className="answer-sources">
      <summary>答案来源</summary>
      <div className="answer-source-content">{sources.length ? sources.map((source, index) => <pre key={index}><LinkifiedText text={source}/></pre>) : <p>暂无来源记录</p>}</div>
    </details>
  </div>;
}
