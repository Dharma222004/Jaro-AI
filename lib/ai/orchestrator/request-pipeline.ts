// lib/ai/orchestrator/request-pipeline.ts
// Stage 1-3: Request parsing, validation, authentication verification, rate limiting, and injection protection.

import type { NextRequest } from 'next/server';
import { resolveRequestAuth, enforceRouteRateLimit, type AuthContext } from '@/lib/security/auth';
import { assessPromptInjection, sanitizeUserMessage } from '@/lib/security/input-guard';
import { recordSecurityAudit } from '@/lib/security/audit-logger';
import type { ConversationContext, ConversationHistoryMessage } from '@/types/conversation';

export interface LocalMemorySnapshotInput {
  workingMemories: Array<{
    id: string;
    type: string;
    eventType?: string;
    summary: string;
    entities: string[];
    confidence: number;
    importance: number;
    updatedAt: string;
  }>;
  episodicMemories: Array<{
    id: string;
    eventType: string;
    title: string;
    summary: string;
    entities: string[];
    eventTimestamp: string;
  }>;
  longTermMemories: Array<{
    id: string;
    category: string;
    title: string;
    value: string;
  }>;
  documentPassages: Array<{
    documentId: string;
    documentTitle: string;
    chunkIndex: number;
    content: string;
    pageNumber?: number | null;
    sectionTitle?: string | null;
    score: number;
  }>;
  watchlistTickers: string[];
}

export interface ValidatedChatRequest {
  requestId: string;
  messageId: string;
  conversationId: string;
  sourceMessageId?: string;
  query: string;
  history: ConversationHistoryMessage[];
  context: ConversationContext;
  localMemorySnapshot?: LocalMemorySnapshotInput;
  memoryEnabled: boolean;
  auth: AuthContext;
  injectionFlagged: boolean;
  injectionReasons: string[];
}

export type RequestPipelineResult =
  | { ok: true; value: ValidatedChatRequest }
  | { ok: false; status: number; error: string; headers?: Record<string, string> };

export async function validateAndPrepareRequest(request: NextRequest): Promise<RequestPipelineResult> {
  const requestId = crypto.randomUUID();
  const messageId = crypto.randomUUID();

  let auth: AuthContext;
  try {
    auth = resolveRequestAuth(request);
  } catch {
    return { ok: false, status: 401, error: 'Invalid authentication session credentials.' };
  }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return { ok: false, status: 400, error: 'Invalid JSON request payload.' };
  }

  const rawQuery =
    typeof body.message === 'string' && body.message.trim() ? body.message :
    typeof body.query === 'string' && body.query.trim() ? body.query :
    typeof body.prompt === 'string' && body.prompt.trim() ? body.prompt :
    typeof body.text === 'string' && body.text.trim() ? body.text :
    typeof body.content === 'string' && body.content.trim() ? body.content :
    '';

  const msgCheck = sanitizeUserMessage(rawQuery, 2000);
  if (!msgCheck.valid) {
    return { ok: false, status: 400, error: msgCheck.error ?? 'A message or question is required.' };
  }

  // Tiered rate limit check (lighter limit for greetings/short queries vs deeper research)
  const isLikelySimple = msgCheck.text.length < 40 && /^(hi|hello|hey|thanks|thank you|what is|explain)\b/i.test(msgCheck.text);
  const limit = enforceRouteRateLimit({
    request,
    bucket: isLikelySimple ? 'chat_simple' : 'chat_research',
    auth,
    requestId,
  });
  if (!limit.allowed) {
    return {
      ok: false,
      status: 429,
      error: 'Too many requests in a short window. Please retry shortly.',
      headers: { 'Retry-After': String(limit.retryAfterSec) },
    };
  }

  // Prompt injection / SQLi / XSS protection
  const injection = assessPromptInjection(msgCheck.text, 'user');
  if (injection.severity === 'high') {
    await recordSecurityAudit({
      ownerKey: auth.ownerKey,
      eventType: 'security_guard',
      action: 'high_risk_prompt_injection_blocked',
      resource: '/api/chat',
      status: 'blocked',
      requestId,
      clientIp: auth.clientIp,
      metadata: { reasons: injection.reasons },
    });
    return {
      ok: false,
      status: 400,
      error: 'Request contains disallowed control or script instructions and cannot be processed.',
    };
  }

  const history: ConversationHistoryMessage[] = Array.isArray(body.history)
    ? body.history
        .filter((message: unknown): message is ConversationHistoryMessage => {
          if (!message || typeof message !== 'object') return false;
          const item = message as Record<string, unknown>;
          return (item.role === 'user' || item.role === 'assistant') && typeof item.content === 'string';
        })
        .slice(-10)
        .map((message) => ({
          role: message.role,
          content: assessPromptInjection(message.content.slice(0, 8_000), 'user').sanitized,
        }))
    : [];

  const rawConvId = typeof body.conversationId === 'string' ? body.conversationId.trim() : '';
  const conversationId = /^[a-zA-Z0-9_-]{8,120}$/.test(rawConvId) ? rawConvId : crypto.randomUUID();
  const sourceMessageId = typeof body.sourceMessageId === 'string' ? body.sourceMessageId.slice(0, 120) : undefined;

  // Never trust unauthenticated body.memoryIdentity over verified auth header/cookie
  const memoryEnabled = auth.authenticated && body.memoryEnabled !== false;

  return {
    ok: true,
    value: {
      requestId,
      messageId,
      conversationId,
      sourceMessageId,
      query: injection.sanitized,
      history,
      context: sanitizeContext(body.context),
      localMemorySnapshot: memoryEnabled ? sanitizeLocalMemorySnapshot(body.localMemorySnapshot) : undefined,
      memoryEnabled,
      auth,
      injectionFlagged: injection.flagged,
      injectionReasons: injection.reasons,
    },
  };
}

function sanitizeLocalMemorySnapshot(value: unknown): LocalMemorySnapshotInput | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Record<string, unknown>;
  const workingMemories = Array.isArray(raw.workingMemories)
    ? raw.workingMemories
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object' && typeof (item as Record<string, unknown>).summary === 'string'))
        .slice(0, 10)
        .map((item) => ({
          id: typeof item.id === 'string' ? item.id.slice(0, 80) : crypto.randomUUID(),
          type: typeof item.type === 'string' ? item.type.slice(0, 30) : 'working',
          eventType: typeof item.eventType === 'string' ? item.eventType.slice(0, 50) : undefined,
          summary: assessPromptInjection(String(item.summary).slice(0, 1000), 'user').sanitized,
          entities: Array.isArray(item.entities) ? item.entities.filter((e): e is string => typeof e === 'string').slice(0, 10) : [],
          confidence: typeof item.confidence === 'number' ? item.confidence : 0.8,
          importance: typeof item.importance === 'number' ? item.importance : 0.6,
          updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt.slice(0, 40) : new Date().toISOString(),
        }))
    : [];
  const episodicMemories = Array.isArray(raw.episodicMemories)
    ? raw.episodicMemories
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object' && typeof (item as Record<string, unknown>).summary === 'string'))
        .slice(0, 8)
        .map((item) => ({
          id: typeof item.id === 'string' ? item.id.slice(0, 80) : crypto.randomUUID(),
          eventType: typeof item.eventType === 'string' ? item.eventType.slice(0, 50) : 'company_research',
          title: typeof item.title === 'string' ? item.title.slice(0, 140) : 'Past event',
          summary: assessPromptInjection(String(item.summary).slice(0, 800), 'user').sanitized,
          entities: Array.isArray(item.entities) ? item.entities.filter((e): e is string => typeof e === 'string').slice(0, 10) : [],
          eventTimestamp: typeof item.eventTimestamp === 'string' ? item.eventTimestamp.slice(0, 40) : new Date().toISOString(),
        }))
    : [];
  const longTermMemories = Array.isArray(raw.longTermMemories)
    ? raw.longTermMemories
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object' && typeof (item as Record<string, unknown>).value === 'string'))
        .slice(0, 10)
        .map((item) => ({
          id: typeof item.id === 'string' ? item.id.slice(0, 80) : crypto.randomUUID(),
          category: typeof item.category === 'string' ? item.category.slice(0, 30) : 'preference',
          title: typeof item.title === 'string' ? item.title.slice(0, 120) : 'Preference',
          value: assessPromptInjection(String(item.value).slice(0, 1000), 'user').sanitized,
        }))
    : [];
  const documentPassages = Array.isArray(raw.documentPassages)
    ? raw.documentPassages
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object' && typeof (item as Record<string, unknown>).content === 'string'))
        .slice(0, 6)
        .map((item) => ({
          documentId: typeof item.documentId === 'string' ? item.documentId.slice(0, 80) : 'local_doc',
          documentTitle: typeof item.documentTitle === 'string' ? item.documentTitle.slice(0, 160) : 'Local Document',
          chunkIndex: typeof item.chunkIndex === 'number' ? item.chunkIndex : 0,
          content: assessPromptInjection(String(item.content).slice(0, 2000), 'user').sanitized,
          pageNumber: typeof item.pageNumber === 'number' ? item.pageNumber : null,
          sectionTitle: typeof item.sectionTitle === 'string' ? item.sectionTitle.slice(0, 120) : null,
          score: typeof item.score === 'number' ? item.score : 0.5,
        }))
    : [];
  const watchlistTickers = Array.isArray(raw.watchlistTickers)
    ? raw.watchlistTickers.filter((t): t is string => typeof t === 'string').slice(0, 20).map((t) => t.slice(0, 40))
    : [];
  return { workingMemories, episodicMemories, longTermMemories, documentPassages, watchlistTickers };
}

export function sanitizeContext(value: unknown): ConversationContext {
  if (!value || typeof value !== 'object') return { activeCompanies: [], reports: {} };
  const raw = value as Partial<ConversationContext>;
  const activeCompanies = Array.isArray(raw.activeCompanies)
    ? raw.activeCompanies
        .filter((company) => company && typeof company.name === 'string' && typeof company.ticker === 'string')
        .slice(0, 4)
    : [];
  const reports =
    raw.reports && typeof raw.reports === 'object'
      ? Object.fromEntries(Object.entries(raw.reports).slice(0, 4))
      : {};
  return {
    activeCompanies,
    activeSector: typeof raw.activeSector === 'string' ? raw.activeSector.slice(0, 100) : null,
    lastIntent: raw.lastIntent,
    reports,
    lastComparisonTickers: Array.isArray(raw.lastComparisonTickers) ? raw.lastComparisonTickers.slice(0, 4) : [],
    investorProfile: raw.investorProfile && typeof raw.investorProfile === 'object' ? raw.investorProfile : undefined,
    lastDecision: raw.lastDecision && typeof raw.lastDecision === 'object' ? raw.lastDecision : undefined,
    selectedTimeframe: typeof raw.selectedTimeframe === 'string' ? raw.selectedTimeframe.slice(0, 30) : null,
    currentTask: typeof raw.currentTask === 'string' ? raw.currentTask.slice(0, 120) : null,
    activeAssumptions: Array.isArray(raw.activeAssumptions)
      ? raw.activeAssumptions.filter((item): item is string => typeof item === 'string').slice(0, 12)
      : [],
    pendingClarifications: Array.isArray(raw.pendingClarifications)
      ? raw.pendingClarifications.filter((item): item is string => typeof item === 'string').slice(0, 8)
      : [],
    conversationSummary: typeof raw.conversationSummary === 'string' ? raw.conversationSummary.slice(0, 3500) : undefined,
  };
}
