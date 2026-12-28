/* Готовит веб-часть для сборки приложения.

   Capacitor собирает ровно то, что лежит в webDir, поэтому страница копируется
   в apk/www. Копия не хранится в репозитории: её каждый раз делает этот скрипт
   или сборка в облаке — так собранное приложение не может разъехаться с сайтом.

   Папка videos НЕ копируется. Девять роликов техники весят 19,32 МБ — это 82 %
   готового APK (23,49 МБ), и лежат в нём без сжатия. Пережимать их смысла нет:
   они уже 640×358 при 208–730 кбит/с, и в 480p стали бы только больше. Те же
   самые файлы отдаёт сайт (deploy/firebase/public/videos), поэтому приложение
   берёт их оттуда и запоминает при первом просмотре. Плата: ролик не откроется
   без интернета, пока его ни разу не смотрели. Всё остальное приложение работает
   офлайн как раньше.

   Заодно кладём в сборку version.json: по нему приложение понимает, какая
   версия у него внутри — это пригодится для обновлений через интернет. */
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..', '..', 'fitness-app');
const DST = path.join(__dirname, '..', 'www');

// Что НЕ кладём внутрь. Список именно пропуска, а не «что скопировать»: новая
// папка в fitness-app попадёт в сборку сама, и забыть про неё нельзя — забыть
// можно только про этот список.
const SKIP_DIRS = ['videos'];

// Обязательные файлы: без них приложение не запустится или будет пустым.
// Видео здесь больше нет нарочно: его в сборке не должно быть вовсе.
const MUST = ['index.html', 'sw.js', 'manifest.json', 'chart.umd.min.js',
              'icons/icon-192.png', 'icons/icon-maskable-512.png'];

function version(){
  try {
    const sw = fs.readFileSync(path.join(SRC, 'sw.js'), 'utf8');
    const m = sw.match(/VERSION\s*=\s*'([^']+)'/);
    return m ? m[1] : '';
  } catch (e) { return ''; }
}
const skipped = { dirs: 0, files: 0, bytes: 0 };

function copyDir(from, to){
  fs.mkdirSync(to, { recursive: true });
  let files = 0, bytes = 0;
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const s = path.join(from, e.name), d = path.join(to, e.name);
    if (e.isDirectory()) {
      if (SKIP_DIRS.includes(e.name)) {
        // Считаем, сколько веса не поехало в приложение: по логу сборки это
        // должно быть видно, иначе непонятно, откуда взялся маленький APK.
        skipped.dirs++;
        for (const f of fs.readdirSync(s, { withFileTypes: true })) {
          if (f.isFile()) {
            skipped.files++;
            skipped.bytes += fs.statSync(path.join(s, f.name)).size;
          }
        }
        continue;
      }
      const r = copyDir(s, d); files += r.files; bytes += r.bytes;
    }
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

// Видео не должны попасть в сборку ни через пропуск, ни через новую папку в
// fitness-app: их вес — это весь смысл отказа от них внутри приложения.
const stray = [];
(function findMp4(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) findMp4(p);
    else if (e.name.toLowerCase().endsWith('.mp4')) stray.push(path.relative(DST, p));
  }
})(DST);
if (stray.length) {
  console.error('в сборку попали видео (' + stray.length + '): ' + stray.join(', '));
  process.exit(1);
}

// Страница ещё может звать видео по старому, местному пути. Провалом это не
// считаем: внутрь приложения видео больше не кладутся по решению владельца, а
// сама страница — не эта задача. Но молчать нельзя: при таком пути у приложения
// плеер пустой, а у сайта всё работает как раньше.
const page = fs.readFileSync(path.join(DST, 'index.html'), 'utf8');
const localRefs = (page.match(/['"(]videos\/[^'")]+\.mp4/g) || []).length;
const localJoin = /['"]videos\/['"]\s*\+/.test(page);
if (localRefs || localJoin) {
  const note = 'страница ещё берёт видео по местному пути (videos/…): внутри '
    + 'приложения их больше нет, поэтому плеер будет пустым, пока страница не '
    + 'начнёт брать их с сайта. Сайт при этом работает как раньше';
  console.log('ВНИМАНИЕ (сборку не останавливает): ' + note);
  if (process.env.GITHUB_ACTIONS) console.log('::warning title=Видео ещё по местному пути::' + note);
}

fs.writeFileSync(path.join(DST, 'version.json'),
  JSON.stringify({ version: ver, builtAt: new Date().toISOString() }, null, 2) + '\n');

console.log('версия: ' + ver);
console.log('файлов: ' + r.files + ' (' + (r.bytes / 1048576).toFixed(1) + ' МБ)');
if (skipped.files) {
  console.log('не кладём внутрь: ' + skipped.dirs + ' папк(а) — ' + skipped.files +
              ' файлов, ' + (skipped.bytes / 1048576).toFixed(2) + ' МБ (' +
              SKIP_DIRS.join(', ') + ')');
}
console.log('видео внутри сборки: ' + (stray.length ? stray.length : 0) + ' (должно быть 0)');
console.log('обязательные файлы на месте, apk/www готов');
