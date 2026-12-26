/* Готовит веб-часть для сборки приложения.

   Capacitor собирает ровно то, что лежит в webDir, поэтому страница копируется
   в apk/www. Копия не хранится в репозитории: её каждый раз делает этот скрипт
   или сборка в облаке — так собранное приложение не может разъехаться с сайтом.

   Заодно кладём в сборку version.json: по нему приложение понимает, какая
   версия у него внутри — это пригодится для обновлений через интернет. */
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..', '..', 'fitness-app');
const DST = path.join(__dirname, '..', 'www');

// Обязательные файлы: без них приложение не запустится или будет пустым.
const MUST = ['index.html', 'sw.js', 'manifest.json', 'chart.umd.min.js',
              'icons/icon-192.png', 'icons/icon-maskable-512.png',
              'videos/берпи.mp4', 'videos/ягодичный-мостик.mp4'];

function version(){
  try {
    const sw = fs.readFileSync(path.join(SRC, 'sw.js'), 'utf8');
    const m = sw.match(/VERSION\s*=\s*'([^']+)'/);
    return m ? m[1] : '';
  } catch (e) { return ''; }
}
function copyDir(from, to){
  fs.mkdirSync(to, { recursive: true });
  let files = 0, bytes = 0;
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const s = path.join(from, e.name), d = path.join(to, e.name);
    if (e.isDirectory()) { const r = copyDir(s, d); files += r.files; bytes += r.bytes; }
    else { fs.copyFileSync(s, d); files++; bytes += fs.statSync(s).size; }
  }
  return { files, bytes };
}

const index = path.join(SRC, 'index.html');
if (!fs.existsSync(index)) {
  console.error('нет fitness-app/index.html — собирать нечего');
  process.exit(1);
}

fs.rmSync(DST, { recursive: true, force: true });
const r = copyDir(SRC, DST);

const ver = version();
if (!ver) { console.error('в sw.js не нашлась VERSION — не понять, что собираем'); process.exit(1); }

const missing = MUST.filter(f => !fs.existsSync(path.join(DST, f)));
if (missing.length) { console.error('в сборке не хватает: ' + missing.join(', ')); process.exit(1); }

fs.writeFileSync(path.join(DST, 'version.json'),
  JSON.stringify({ version: ver, builtAt: new Date().toISOString() }, null, 2) + '\n');

console.log('версия: ' + ver);
console.log('файлов: ' + r.files + ' (' + (r.bytes / 1048576).toFixed(1) + ' МБ)');
console.log('обязательные файлы на месте, apk/www готов');
