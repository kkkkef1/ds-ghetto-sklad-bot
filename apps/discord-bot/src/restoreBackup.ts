// ===================== ВОССТАНОВЛЕНИЕ ИЗ НЕДЕЛЬНОГО АРХИВА =====================
//
// Запуск (бота лучше остановить, иначе он перезапишет файлы своими данными):
//   pnpm --filter @workspace/discord-bot run restore-backup -- <архив.json.gz> [папка, по умолчанию ./data]
// Каждый файл из архива кладётся в папку. Если такой файл уже есть, он не затирается, а переименовывается в
// «<имя>.before-restore-<время>».

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { unpackBackup } from "./backupArchive.js";

const [archive, dirArg] = process.argv.slice(2).filter((a) => a !== "--");
if (!archive) {
  console.error("Использование: restore-backup <архив.json.gz> [папка, по умолчанию ./data]");
  process.exit(1);
}

try {
  const bundle = unpackBackup(readFileSync(archive));
  const target = path.resolve(dirArg || path.join(process.cwd(), "data"));
  mkdirSync(target, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  let restored = 0;
  for (const [name, content] of Object.entries(bundle.files)) {
    if (name !== path.basename(name) || name.startsWith(".")) {
      console.warn(`Пропускаю подозрительное имя файла в архиве: ${name}`);
      continue;
    }
    const file = path.join(target, name);
    if (existsSync(file)) renameSync(file, `${file}.before-restore-${stamp}`);
    writeFileSync(file, content, "utf8");
    restored++;
  }
  console.log(`Готово: восстановлено файлов ${restored} из архива от ${bundle.createdAt} в папку ${target}.`);
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}
