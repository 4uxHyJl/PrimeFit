/* Дописывает в сгенерированный Android-проект подпись и номер версии.

   Платформа android/ не хранится в репозитории — её создаёт `cap add android`
   прямо на сборке. Значит, настройки подписи нужно вносить туда же, иначе
   assembleRelease выдаст файл, который телефон откажется ставить.

   Пароли не попадают ни в файл, ни в репозиторий: gradle читает их из
   переменных окружения, которые приходят из секретов GitHub.

   Номер версии берём из номера сборки GitHub: Android требует, чтобы у каждой
   следующей версии он был больше прежнего, иначе обновление не встанет. */
const fs = require('fs');
const path = require('path');

const GRADLE = path.join(__dirname, '..', 'android', 'app', 'build.gradle');

const SIGNING = `    signingConfigs {
        release {
            // Пароли — только из окружения, в файле их нет.
            storeFile file(System.getenv("PF_KEYSTORE_PATH") ?: "primefit.keystore")
            // Ключ собран OpenSSL в формате PKCS12 — говорим об этом прямо, иначе
            // Gradle попробует прочитать его как JKS и сборка упадёт.
            storeType System.getenv("PF_STORE_TYPE") ?: "PKCS12"
            storePassword System.getenv("PF_STORE_PASSWORD")
            keyAlias System.getenv("PF_KEY_ALIAS")
            // В PKCS12 ключ защищён тем же паролем, что и хранилище. Берём именно
            // его: отдельный KEY_PASSWORD тут ни к чему, а опечатка в нём ломает
            // подпись на самой последней задаче — packageRelease.
            keyPassword System.getenv("PF_STORE_PASSWORD") ?: System.getenv("PF_KEY_PASSWORD")
        }
    }
`;

function fail(msg){ console.error(msg); process.exit(1); }

if (!fs.existsSync(GRADLE)) {
  fail('нет android/app/build.gradle — сначала `npx cap add android`');
}

let g = fs.readFileSync(GRADLE, 'utf8');

if (g.includes('PF_KEYSTORE_PATH')) {
  console.log('подпись уже прописана — второй раз не нужно');
} else {
  const at = g.indexOf('buildTypes {');
  if (at < 0) fail('в build.gradle нет блока buildTypes — версия Capacitor изменилась, правь скрипт');
  g = g.slice(0, at) + SIGNING + '    ' + g.slice(at);

  // Внутри release-сборки включаем эту подпись.
  const before = g;
  g = g.replace(/buildTypes\s*\{(\s*)release\s*\{/, (m, ws) =>
    'buildTypes {' + ws + 'release {' + ws + '    signingConfig signingConfigs.release');
  if (g === before) fail('не нашёл блок release внутри buildTypes — версия Capacitor изменилась');
  console.log('подпись прописана');
}

// Версия приложения: имя — из sw.js, номер — из номера сборки.
const code = String(process.env.PF_VERSION_CODE || '').trim();
if (code) {
  const before = g;
  g = g.replace(/versionCode\s+\d+/, 'versionCode ' + code);
  if (g === before) console.warn('внимание: не нашёл versionCode — номер версии не обновлён');
  else console.log('versionCode: ' + code);
} else {
  console.warn('внимание: PF_VERSION_CODE не задан, останется единица из шаблона');
}

const name = String(process.env.PF_VERSION_NAME || '').trim();
if (name) {
  const before = g;
  g = g.replace(/versionName\s+"[^"]*"/, 'versionName "' + name + '"');
  if (g !== before) console.log('versionName: ' + name);
}

fs.writeFileSync(GRADLE, g);

// Проверяем, что получилось именно то, что нужно.
const check = fs.readFileSync(GRADLE, 'utf8');
const ok = check.includes('signingConfig signingConfigs.release')
        && check.includes('PF_KEYSTORE_PATH')
        && check.includes('storeType')
        && (!code || check.includes('versionCode ' + code));
console.log(ok ? 'build.gradle готов к сборке' : 'ОШИБКА: правки не применились');
process.exit(ok ? 0 : 1);
