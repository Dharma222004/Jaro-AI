// lib/memory/extraction.ts
// Extract and store meaningful memories after each AI response (non-blocking)

import { buildMemoryCandidates } from './policy';
import { createOrUpdateMemory } from './store';
import { createEpisode } from './episodic-store';
import { upsertLongTermMemory } from './long-term-store';
import type { ConversationContext } from '@/types/conversation';
import type { QueryClassification } from '@/types/conversation';

export interface ExtractionParams {
  identity: string;
  query: string;
  response: string;
  conversationId: string;
  sourceMessageId?: string;
  classification?: QueryClassification;
  context: ConversationContext;
}

export interface ExtractedMemoryPackage {
  candidates: ReturnType<typeof buildMemoryCandidates>;
  episode?: {
    id: string;
    conversationId: string;
    eventType: 'company_research' | 'investment_decision' | 'document_analysis' | 'user_preference' | 'project_decision' | 'tool_execution' | 'stock_comparison' | 'portfolio_analysis' | 'error' | 'task_completion';
    title: string;
    summary: string;
    entities: string[];
    documentIds: string[];
    outcome: 'success' | 'failure' | 'partial' | 'pending';
    importance: number;
    confidence: number;
    eventTimestamp: string;
  };
  longTerm?: {
    id: string;
    category: 'semantic' | 'procedural' | 'preference' | 'project';
    title: string;
    value: string;
    summary: string;
    sourceType: string;
    confidence: number;
    importance: number;
  };
}

export function buildExtractedMemoryPackage(params: Omit<ExtractionParams, 'identity'>): ExtractedMemoryPackage {
  const { query, response, conversationId, sourceMessageId, classification, context } = params;
  const candidates = buildMemoryCandidates({ query, conversationId, sourceMessageId, classification, context });
  const now = new Date().toISOString();

  let episode: ExtractedMemoryPackage['episode'];
  if (classification && shouldCreateRichEpisode(classification.intent)) {
    const companies = context.activeCompanies.slice(0, 4);
    const entities = companies.map((c) => c.ticker);
    episode = {
      id: `ep_${crypto.randomUUID()}`,
      conversationId,
      eventType: mapIntentToEventType(classification.intent),
      title: generateEpisodeTitle(query, companies),
      summary: generateEpisodeSummary(query, response, companies, classification),
      entities,
      documentIds: [],
      outcome: 'success',
      importance: classification.intent === 'investment_decision' ? 0.9 : 0.65,
      confidence: classification.confidence,
      eventTimestamp: now,
    };
  }

  let longTerm: ExtractedMemoryPackage['longTerm'];
  if (hasExplicitSaveIntent(query)) {
    const lower = query.toLowerCase();
    const isProject = /jaro ai|project|architecture|implementation|deployment|bug|module|feature/.test(lower);
    const isProcedural = /format|report style|citation|table|structure|how to|workflow/.test(lower);
    const category = isProject ? 'project' : isProcedural ? 'procedural' : 'preference';
    const value = stripSaveCommand(query);
    if (value && value.length >= 10) {
      longTerm = {
        id: `ltm_${crypto.randomUUID()}`,
        category,
        title: value.slice(0, 100),
        value: value.slice(0, 2000),
        summary: `${value.slice(0, 100)}: ${value.slice(0, 200)}`,
        sourceType: 'user_explicit',
        confidence: 1.0,
        importance: 0.9,
      };
    }
  }

  return { candidates, episode, longTerm };
}

export async function extractAndStoreMemories(params: ExtractionParams): Promise<ExtractedMemoryPackage> {
  const { identity, query, conversationId, sourceMessageId, classification, context } = params;
  const pkg = buildExtractedMemoryPackage({
    query,
    response: params.response,
    conversationId,
    sourceMessageId,
    classification,
    context,
  });

  try {
    await Promise.allSettled(pkg.candidates.map((c) => createOrUpdateMemory(identity, c)));

    if (pkg.episode) {
      await createEpisode(identity, {
        conversationId: pkg.episode.conversationId,
        eventType: pkg.episode.eventType,
        title: pkg.episode.title,
        summary: pkg.episode.summary,
        entities: pkg.episode.entities,
        sourceMessageId,
        outcome: pkg.episode.outcome,
        importance: pkg.episode.importance,
        confidence: pkg.episode.confidence,
        metadata: {
          intent: classification?.intent,
          sector: classification?.sector,
          horizon: context.investorProfile?.horizon,
          queryTimestamp: pkg.episode.eventTimestamp,
        },
      }).catch(() => {});
    }

    if (pkg.longTerm) {
      await upsertLongTermMemory(identity, {
        category: pkg.longTerm.category,
        title: pkg.longTerm.title,
        value: pkg.longTerm.value,
        sourceType: 'user_explicit',
        sourceRef: conversationId,
        confidence: pkg.longTerm.confidence,
        importance: pkg.longTerm.importance,
      }).catch(() => {});
    }
  } catch (err) {
    console.warn('[memory/extraction] Non-fatal extraction error:', err instanceof Error ? err.message : err);
  }
  return pkg;
}

function shouldCreateRichEpisode(intent: string): boolean {
  return ['company_research', 'investment_decision', 'stock_comparison', 'technical_analysis', 'portfolio_analysis', 'financial_education'].includes(intent);
}

function mapIntentToEventType(intent: string): 'company_research' | 'investment_decision' | 'document_analysis' | 'user_preference' | 'project_decision' | 'tool_execution' | 'stock_comparison' | 'portfolio_analysis' | 'error' | 'task_completion' {
  const map: Record<string, 'company_research' | 'investment_decision' | 'document_analysis' | 'user_preference' | 'project_decision' | 'tool_execution' | 'stock_comparison' | 'portfolio_analysis' | 'error' | 'task_completion'> = {
    'company_research': 'company_research',
    'investment_decision': 'investment_decision',
    'stock_comparison': 'stock_comparison',
    'technical_analysis': 'company_research',
    'portfolio_analysis': 'portfolio_analysis',
  };
  return map[intent] ?? 'company_research';
}

function generateEpisodeTitle(query: string, companies: Array<{ ticker: string; name: string }>): string {
  if (companies.length === 0) return query.slice(0, 100);
  if (companies.length === 1) return `Research: ${companies[0].name} (${companies[0].ticker})`;
  return `Comparison: ${companies.map(c => c.ticker).join(' vs ')}`;
}

function generateEpisodeSummary(query: string, response: string, companies: Array<{ ticker: string }>, classification: QueryClassification): string {
  const tickers = companies.map(c => c.ticker).join(', ');
  const intentLabel = classification.intent.replace(/_/g, ' ');
  return `User requested ${intentLabel}${tickers ? ` for ${tickers}` : ''}. Query: "${query.slice(0, 200)}". Response provided covering ${intentLabel} analysis.`;
}

function hasExplicitSaveIntent(query: string): boolean {
  return /\b(remember (?:that|this|my)|save (?:this|my preference)|from now on|i prefer (?:reports?|answers?|format))\b/i.test(query);
}

function stripSaveCommand(query: string): string {
  return query.replace(/^.*?\b(?:remember (?:that|this)|save (?:this|my preference)|from now on[,]?|i prefer)\b\s*/i, '').trim();
}
