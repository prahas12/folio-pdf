import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';

function resolveEngineInvocation(command: string): { bin: string; args: string[]; env: NodeJS.ProcessEnv } {
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (resourcesPath) {
    const packagedExe = path.join(resourcesPath, 'engine', 'folio-pdf-engine.exe');
    const packagedOcr = path.join(resourcesPath, 'engine', 'win_ocr.ps1');
    if (fs.existsSync(packagedExe)) {
      return {
        bin: packagedExe,
        args: [command],
        env: {
          ...process.env,
          FOLIO_WIN_OCR_PS1: fs.existsSync(packagedOcr) ? packagedOcr : ''
        }
      };
    }
  }
  const engineScript = path.resolve(__dirname, '..', '..', 'scripts', 'pdf_engine.py');
  const devOcr = path.resolve(__dirname, '..', '..', 'scripts', 'win_ocr.ps1');
  return {
    bin: 'python',
    args: [engineScript, command],
    env: {
      ...process.env,
      FOLIO_WIN_OCR_PS1: devOcr
    }
  };
}

export interface EngineResponse {
  ok: boolean;
  error?: string;
  [key: string]: unknown;
}

export function runPdfEngine(command: string, payload: Record<string, unknown>, timeoutMs = 180000): Promise<EngineResponse> {
  const inv = resolveEngineInvocation(command);
  return new Promise((resolve, reject) => {
    const child = execFile(
      inv.bin,
      inv.args,
      {
        env: inv.env,
        maxBuffer: 64 * 1024 * 1024,
        timeout: timeoutMs,
        windowsHide: true
      },
      (err, stdout, stderr) => {
        const trimmed = (stdout || '').trim();
        if (trimmed) {
          const lines = trimmed.split(/\r?\n/).reverse();
          for (const line of lines) {
            const l = line.trim();
            if (!l.startsWith('{')) continue;
            try {
              const parsed = JSON.parse(l) as EngineResponse;
              resolve(parsed);
              return;
            } catch {
              // continue scanning upwards
            }
          }
        }
        if (err) {
          reject(new Error(stderr?.trim() || err.message || `PDF engine command '${command}' failed.`));
          return;
        }
        reject(new Error(`Invalid JSON output from PDF engine '${command}'.`));
      }
    );
    child.stdin?.write(JSON.stringify(payload));
    child.stdin?.end();
  });
}

export function detectWindowsOcrLanguages(): Promise<string[]> {
  return new Promise((resolve) => {
    execFile(
      'powershell',
      [
        '-NoProfile',
        '-Command',
        "try { [void][Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]; [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages | ForEach-Object { $_.LanguageTag } } catch { '' }"
      ],
      { windowsHide: true, timeout: 10000 },
      (_err, stdout) => {
        const langs = (stdout || '')
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean);
        resolve(langs.length > 0 ? langs : ['en-US']);
      }
    );
  });
}

export async function writeXlsxFromSheets(
  sheets: Array<{ name: string; rows: string[][] }>,
  outputPath: string
): Promise<{ sizeBytes: number; sheetCount: number }> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Folio PDF';
  wb.created = new Date();

  for (const s of sheets) {
    const ws = wb.addWorksheet((s.name || 'Sheet').slice(0, 31));
    for (let r = 0; r < s.rows.length; r++) {
      const row = ws.addRow(s.rows[r]);
      if (r === 0 && s.rows.length > 1) {
        row.font = { bold: true };
      }
    }
    ws.columns.forEach((col) => {
      let maxLen = 10;
      col.eachCell?.({ includeEmpty: false }, (cell) => {
        const len = String(cell.value ?? '').length;
        if (len > maxLen) maxLen = len;
      });
      col.width = Math.min(52, maxLen + 2);
    });
  }

  const out = path.resolve(outputPath);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const tmp = path.join(path.dirname(out), `.folio-xlsx-${Date.now()}.xlsx`);
  await wb.xlsx.writeFile(tmp);
  fs.renameSync(tmp, out);
  return { sizeBytes: fs.statSync(out).size, sheetCount: sheets.length };
}

export function writeTempPdfBytes(bytes: Buffer, name = 'doc.pdf'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'folio-mem-'));
  const target = path.join(dir, path.basename(name));
  fs.writeFileSync(target, bytes);
  return target;
}
