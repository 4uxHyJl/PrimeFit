/* Готовит рабочую копию к ТЕСТОВОЙ сборке.

   Тестовая сборка ставится рядом с боевой на тот же телефон. Значит, она обязана
   быть другим приложением: другое имя пакета (иначе Android считает её той же
   программой и обновит ею боевую), другое имя на экране (иначе их не различить)
   и другой облачный документ (иначе тестовые правки уедут в боевые данные, а
   вернуть их будет нечем).

   Что делает скрипт:
     1. в capacitor.config.json меняет appId и appName. Из appId Capacitor делает
        и applicationId, и пространство имён, и класс MainActivity — поэтому
        «PrimeFit тест» получается отдельным приложением целиком, а не подделкой;
     2. в собранной копии страницы (apk/www/index.html) меняет идентификатор
        общего облачного документа и префикс документа аккаунта. Документ аккаунта
        тоже меняется: без этого вход в тот же аккаунт из тестовой сборки писал бы
        в боевой документ `u-<uid>`, и вся изоляция обошлась бы стороной;
     3. если хоть одна замена не нашлась — падает. Молча пропущенная замена хуже
        всего: сборка выглядела бы тестовой, а данные трогала боевые.

   Правится ТОЛЬКО рабочая копия на машине сборки: fitness-app/index.html не
   затрагивается никогда (там источник правды, его собирает sync-www.js).

   Запуск (на машине сборки, из папки apk):
     node scripts/make-test-build.js
   Для проверки самого скрипта пути можно задать:
     node scripts/make-test-build.js --config <файл> --www <файл> */
const fs = require('fs');
const path = require('path');

// Единственное место, где записаны тестовые отличия: их же берёт проверка
// готового файла в конвейере, чтобы не заводить второй список.
const TEST = {
  appId: 'ru.primefit.app.test',
  appName: 'PrimeFit тест',
  docId: 'pf-test-0000test0000test',
  versionSuffix: '-test',
  productionAppId: 'ru.primefit.app',
  productionAppName: 'PrimeFit',
  productionDocId: 'pf-918749c2241cc97a34817a0c',
  // Документ аккаунта строится в коде страницы так: ('u-' + auth.uid).
  accountExpr: "('u-' + auth.uid)",
  accountExprTest: "('u-test-' + auth.uid)"
};

function fail(msg) {
  console.error('ОШИБКА: ' + msg);
  process.exit(1);
}

function arg(name, fallback) {
  const i = process.argv.indexOf('--' + name);
  return (i >= 0 && process.argv[i + 1]) ? process.argv[i + 1] : fallback;
}

function replaceAll(text, from, to, what, file) {
  const count = text.split(from).length - 1;
  if (count === 0) {
    fail(what + ': в ' + file + ' не нашлось «' + from + '» — замена не применилась бы, ' +
         'а сборка выглядела бы тестовой');
  }
  if (text.split(to).length - 1 > 0 && from !== to) {
    fail(what + ': в ' + file + ' уже стоит «' + to + '» — файл уже подменён');
  }
  console.log('  ' + what + ': ' + count + ' раз(а)');
  return text.split(from).join(to);
}

function main() {
  const apkDir = path.join(__dirname, '..');
  const configPath = path.resolve(arg('config', path.join(apkDir, 'capacitor.config.json')));
  const wwwPath = path.resolve(arg('www', path.join(apkDir, 'www', 'index.html')));

  console.log('=== тестовая сборка: отделяем от боевой');
  console.log('  настройки: ' + configPath);
  console.log('  страница:  ' + wwwPath);

  if (!fs.existsSync(configPath)) fail('нет настроек оболочки: ' + configPath);
  if (!fs.existsSync(wwwPath)) {
    fail('нет собранной страницы: ' + wwwPath + ' — сначала `node scripts/sync-www.js`');
  }

  // ---- 1. Настройки приложения ----
  let cfg;
  try {
    cfg = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch (e) {
    fail('настройки оболочки не разбираются как JSON: ' + e.message);
  }
  if ((cfg.appId || '') !== TEST.productionAppId) {
    fail('в настройках неожиданный appId «' + cfg.appId + '»: ожидался ' +
         TEST.productionAppId + '. Править наугад нельзя — можно собрать что угодно');
  }
  cfg.appId = TEST.appId;
  cfg.appName = TEST.appName;
  fs.writeFileSync(configPath, JSON.stringify(cfg, null, 2) + '\n');
  console.log('  appId:    ' + TEST.productionAppId + ' → ' + TEST.appId);
  console.log('  appName:  «' + TEST.productionAppName + '» → «' + TEST.appName + '»');

  // ---- 2. Копия страницы ----
  let html = fs.readFileSync(wwwPath, 'utf8');
  const docCount = html.split(TEST.productionDocId).length - 1;
  if (docCount === 0) {
    fail('в собранной странице нет боевого идентификатора документа «' + TEST.productionDocId +
         '» — облачная синхронизация устроена иначе, и изоляция не применилась. ' +
         'Сверить с fitness-app/index.html и поправить этот скрипт');
  }
  html = replaceAll(html, TEST.productionDocId, TEST.docId,
                    'общий облачный документ', path.basename(wwwPath));
  // Документ аккаунта: без этой замены тестовая сборка с тем же входом писала бы
  // в боевой документ.
  html = replaceAll(html, TEST.accountExpr, TEST.accountExprTest,
                    'документ аккаунта', path.basename(wwwPath));
  fs.writeFileSync(wwwPath, html);

  // Проверяем результат, а не надежду: боевого идентификатора не должно остаться.
  const after = fs.readFileSync(wwwPath, 'utf8');
  if (after.includes(TEST.productionDocId)) {
    fail('в собранной странице остался боевой идентификатор документа — изоляция неполная');
  }
  if (after.includes(TEST.accountExpr)) {
    fail('в собранной странице остался боевой документ аккаунта — изоляция неполная');
  }
  console.log('  проверено: боевого документа и боевого документа аккаунта в копии нет');
  console.log('');
  console.log('копия готова к тестовой сборке: ' + TEST.appId + ', «' + TEST.appName + '»');
}

if (require.main === module) main();

module.exports = TEST;
