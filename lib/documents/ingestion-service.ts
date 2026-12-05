// lib/documents/ingestion-service.ts
import { createHash } from 'node:crypto';
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseDocument } from './parser';
import { chunkDocument } from './chunker';
import { generateEmbedding } from './embedding';
import { createDocumentRecord, saveDocumentChunks, updateDocumentStatus } from './store';
import { memoryOwnerKey } from '@/lib/memory/identity';
import { ensurePathWithinDirectory, sanitizeStorageFilename } from '@/lib/security/input-guard';
import { recordSecurityAudit } from '@/lib/security/audit-logger';

import os from 'node:os';

const isServerless = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.LAMBDA_TASK_ROOT);
const DOCS_BASE_DIR = process.env.DOCS_STORAGE_DIR ?? (isServerless ? path.join(os.tmpdir(), 'jaro-documents') : path.join(process.cwd(), 'data', 'documents'));

export interface IngestionResult {
  documentId: string;
  status: 'indexed' | 'partial' | 'failed';
  chunkCount: number;
  pageCount: number;
  warnings: string[];
  errors: string[];
  documentRecord?: {
    id: string;
    title: string;
    fileName: string;
    fileType: string;
    fileSize?: number | null;
    documentCategory: string;
    reportingPeriod?: string | null;
    ingestionStatus: string;
    pageCount?: number | null;
    chunkCount?: number | null;
    version: number;
    createdAt: string;
  };
  parsedChunks?: Array<{
    id: string;
    documentId: string;
    documentTitle: string;
    chunkIndex: number;
    content: string;
    contentType: string;
    pageNumber?: number | null;
    sectionTitle?: string | null;
  }>;
}

export async function ingestDocument(identity: string, params: {
  filePath: string;
  fileName: string;
  fileType: string;
  fileSize?: number;
  title?: string;
  sourceUrl?: string;
  companyId?: string;
  documentCategory?: string;
  publicationDate?: Date;
  reportingPeriod?: string;
  reportingBasis?: string;
}): Promise<IngestionResult> {
  const ownerKey = memoryOwnerKey(identity);
  const errors: string[] = [];

  if (!existsSync(params.filePath)) {
    return { documentId: '', status: 'failed', chunkCount: 0, pageCount: 0, warnings: [], errors: ['File not found: ' + params.filePath] };
  }

  // Content hash for deduplication
  const fileBuffer = readFileSync(params.filePath);
  const contentHash = createHash('sha256').update(fileBuffer).digest('hex');

  // Ensure storage directory exists and sanitize filename against path traversal
  const ownerDir = ensurePathWithinDirectory(DOCS_BASE_DIR, path.join(/*turbopackIgnore: true*/ DOCS_BASE_DIR, ownerKey.slice(0, 16)));
  if (!existsSync(/*turbopackIgnore: true*/ ownerDir)) mkdirSync(ownerDir, { recursive: true });

  // Copy file to managed storage using strictly sanitized filename inside ownerDir
  const safeFileName = sanitizeStorageFilename(params.fileName);
  const storageKey = ensurePathWithinDirectory(ownerDir, path.join(ownerDir, `${Date.now()}_${safeFileName}`));
  writeFileSync(storageKey, fileBuffer);

  // Create document record (tolerate serverless DB unavailability; return local chunks regardless)
  const fallbackId = `doc_${crypto.randomUUID()}`;
  const docTitle = params.title ?? safeFileName;
  let docRecordId = fallbackId;
  let docCreatedAt = new Date().toISOString();
  try {
    const docRecord = await createDocumentRecord(identity, {
      title: docTitle,
      fileName: safeFileName,
      fileType: params.fileType,
      fileSize: params.fileSize ?? fileBuffer.byteLength,
      sourceUrl: params.sourceUrl,
      companyId: params.companyId,
      documentCategory: params.documentCategory,
      publicationDate: params.publicationDate,
      reportingPeriod: params.reportingPeriod,
      reportingBasis: params.reportingBasis,
      storageKey,
      contentHash,
    });
    docRecordId = docRecord.id;
    docCreatedAt = docRecord.createdAt;
    await updateDocumentStatus(identity, docRecordId, 'processing');
  } catch {
    // Non-fatal on ephemeral serverless DB
  }

  // Parse document
  let parsed;
  try {
    parsed = await parseDocument(storageKey, params.fileType);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Parse error';
    errors.push(msg);
    await updateDocumentStatus(identity, docRecordId, 'failed', { ingestionError: msg }).catch(() => {});
    return { documentId: docRecordId, status: 'failed', chunkCount: 0, pageCount: 0, warnings: [], errors };
  }

  // Chunk document
  const rawChunks = chunkDocument(parsed);

  // Generate embeddings (best-effort)
  const chunksWithEmbeddings = await Promise.all(
    rawChunks.map(async (chunk) => {
      const embedding = await generateEmbedding(chunk.content).catch(() => null);
      return {
        ...chunk,
        embeddingJson: embedding ? JSON.stringify(embedding) : undefined,
      };
    })
  );

  // Save chunks best-effort
  const pageCount = parsed.metadata.pageCount ?? parsed.pages.length;
  try {
    await saveDocumentChunks(docRecordId, ownerKey, chunksWithEmbeddings);
    await updateDocumentStatus(identity, docRecordId, 'indexed', {
      pageCount,
      chunkCount: chunksWithEmbeddings.length,
    });
  } catch {
    // Non-fatal: client persists returned parsedChunks in IndexedDB
  }

  await recordSecurityAudit({
    ownerKey,
    eventType: 'memory_change',
    action: 'document_ingest',
    resource: docRecordId,
    status: errors.length ? 'error' : 'success',
    metadata: { fileName: safeFileName, chunkCount: chunksWithEmbeddings.length },
  }).catch(() => {});

  return {
    documentId: docRecordId,
    status: errors.length ? 'partial' : 'indexed',
    chunkCount: chunksWithEmbeddings.length,
    pageCount,
    warnings: parsed.warnings,
    errors,
    documentRecord: {
      id: docRecordId,
      title: docTitle,
      fileName: safeFileName,
      fileType: params.fileType,
      fileSize: params.fileSize ?? fileBuffer.byteLength,
      documentCategory: params.documentCategory ?? 'general',
      reportingPeriod: params.reportingPeriod ?? null,
      ingestionStatus: 'indexed',
      pageCount,
      chunkCount: chunksWithEmbeddings.length,
      version: 1,
      createdAt: docCreatedAt,
    },
    parsedChunks: chunksWithEmbeddings.slice(0, 300).map((c) => ({
      id: `${docRecordId}_c_${c.chunkIndex}`,
      documentId: docRecordId,
      documentTitle: docTitle,
      chunkIndex: c.chunkIndex,
      content: c.content.slice(0, 4000),
      contentType: c.contentType,
      pageNumber: c.pageNumber ?? null,
      sectionTitle: c.sectionTitle ?? null,
    })),
  };
}
