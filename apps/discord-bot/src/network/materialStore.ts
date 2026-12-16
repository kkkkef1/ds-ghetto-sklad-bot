// Запросы материалов: файл data/material-requests.json (MATERIAL_REQUESTS_FILE). Решённые старше 60 дней удаляются при загрузке.

import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { hasStoreFile, readStoreFile, registerStoreFile, writeStoreFile } from "../storage.js";
import type { MaterialRequest } from "./materialLogic.js";

const FILE = process.env.MATERIAL_REQUESTS_FILE || `${process.cwd()}/data/material-requests.json`;
registerStoreFile(FILE);
const KEEP_MS = 60 * 24 * 60 * 60 * 1000;

function load(): Record<string, MaterialRequest> {
  try {
    if (hasStoreFile(FILE)) {
      const raw = JSON.parse(readStoreFile(FILE)) as Record<string, MaterialRequest>;
      const now = Date.now();
      return Object.fromEntries(Object.entries(raw).filter(([, r]) => r && (r.status === "pending" || now - r.createdAt < KEEP_MS)));
    }
  } catch (err) {
    console.error("[material] Не удалось прочитать файл запросов, начинаю с пустого:", err);
  }
  return {};
}

const data = load();
let scheduled = false;

export function persist(): void {
  if (scheduled) return;
  scheduled = true;
  queueMicrotask(() => {
    scheduled = false;
    try {
      mkdirSync(dirname(FILE), { recursive: true });
      writeStoreFile(FILE, JSON.stringify(data, null, 2));
    } catch (err) {
      console.error("[material] Не удалось сохранить файл запросов:", err);
    }
  });
}

export const getRequest = (id: string): MaterialRequest | undefined => data[id];

export function createRequest(fields: Omit<MaterialRequest, "id" | "messageId" | "threadId" | "status" | "decidedBy" | "reason" | "createdAt">): MaterialRequest {
  const id = randomBytes(5).toString("hex");
  const r: MaterialRequest = { ...fields, id, messageId: null, threadId: null, status: "pending", decidedBy: null, reason: null, createdAt: Date.now() };
  data[id] = r;
  persist();
  return r;
}

export function removeRequest(id: string): void {
  delete data[id];
  persist();
}
