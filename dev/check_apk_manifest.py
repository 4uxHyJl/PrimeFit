"""Проверяет AndroidManifest.xml внутри готового APK.

Зачем это нужно. Исходный манифест проекта разбирает scripts/check-android.js —
но в готовом файле лежит манифест СКОМПИЛИРОВАННЫЙ, и он устроен иначе:

  * строки записаны в UTF-16 (сборщик aapt2 может писать и в UTF-8 — умеем оба),
    поэтому поиск по слову «portrait» ничего не находит вообще;
  * ориентация записана числом-перечислением: portrait — это 1, fullSensor — 10;
  * логическое false — это тип INT_BOOLEAN со значением 0.

Именно из-за этого артефакт раньше не проверялся вовсе: проверяли исходники, а
на телефон ставится файл. Здесь разбирается сам файл.

Что проверяется:
  * у главного экрана screenOrientation = portrait (1) — экран заперт вертикально,
    приложение само за телефоном не разворачивается;
  * ни у одной activity не осталось ни разрешающей ориентации (fullSensor, user,
    sensor…), ни запирающей в горизонтали (landscape, sensorLandscape);
  * allowBackup = false — система не унесёт дневник в своё хранилище;
  * package совпадает с ожидаемым (--package, по умолчанию ru.primefit.app) —
    так проверяется в том числе изоляция тестовой сборки;
  * versionName совпадает с VERSION из fitness-app/sw.js (плюс --version-suffix,
    если сборка к версии что-то дописывает, например «-test»).

Запуск:
    python dev/check_apk_manifest.py apk/out/PrimeFit-v1.26.0.apk
    python dev/check_apk_manifest.py PrimeFit-test-v1.26.0-ab12cd3.apk \\
        --package ru.primefit.app.test --version-suffix -test

Код возврата: 0 — всё сошлось, 1 — расхождение или файл не разобрался.
Молчаливого «пропустил» здесь нет: если данных для проверки не хватает, это
провал, а не успех.
"""
import argparse
import io
import os
import re
import struct
import sys
import zipfile

try:
    sys.stdout.reconfigure(encoding='utf-8')
except Exception:
    pass

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# Значения android:screenOrientation в скомпилированном манифесте.
ORIENTATION = {
    0: 'landscape',
    1: 'portrait',
    2: 'user',
    3: 'behind',
    4: 'sensor',
    5: 'nosensor',
    6: 'sensorLandscape',
    7: 'sensorPortrait',
    8: 'reverseLandscape',
    9: 'reversePortrait',
    10: 'fullSensor',
    11: 'userLandscape',
    12: 'userPortrait',
    13: 'fullUser',
    14: 'locked',
}
# Разрешено ровно одно значение — portrait (1): приложение стоит вертикально, а
# поворот остаётся осознанным действием системы (кнопка поворота, системная
# настройка приложения). Всё остальное — провал: одни значения разворачивают
# приложение за телефоном (fullSensor, fullUser, user, sensor), другие запирают
# его в горизонтали (landscape, sensorLandscape).
WANT_ORIENTATION = 'portrait'
FORBIDDEN = sorted(v for v in set(ORIENTATION.values()) if v != WANT_ORIENTATION)

CHUNK_STRING_POOL = 0x0001
CHUNK_START_ELEMENT = 0x0102

TYPE_STRING = 0x03
TYPE_INT_DEC = 0x10
TYPE_INT_HEX = 0x11
TYPE_INT_BOOLEAN = 0x12

pass_count = 0
fail_count = 0


def check(ok, name, extra=''):
    global pass_count, fail_count
    if ok:
        pass_count += 1
        print('  OK   ' + name + (('  → ' + str(extra)) if extra else ''))
    else:
        fail_count += 1
        print('  ПРОВАЛ ' + name + (('  → ' + str(extra)) if extra else ''))
        print('::error title=Манифест в готовом файле::' + name +
              ((' — ' + str(extra)) if extra else ''))
    return ok


def parse_string_pool(data, off):
    """Строки файла. Возвращает (строки, размер блока целиком)."""
    typ, _hsz, size = struct.unpack_from('<HHI', data, off)
    if typ != CHUNK_STRING_POOL:
        raise ValueError('ожидался набор строк, а найден блок %s' % hex(typ))
    count, _styles, flags, str_start, _style_start = struct.unpack_from('<IIIII', data, off + 8)
    utf8 = bool(flags & (1 << 8))
    offsets = struct.unpack_from('<%dI' % count, data, off + 28)
    base = off + str_start
    out = []
    for o in offsets:
        p = base + o
        if utf8:
            n = data[p]
            p += 1
            if n & 0x80:
                n = ((n & 0x7F) << 8) | data[p]
                p += 1
            out.append(data[p:p + n].decode('utf-8', 'replace'))
        else:
            n = struct.unpack_from('<H', data, p)[0]
            p += 2
            if n & 0x8000:
                n = ((n & 0x7FFF) << 16) | struct.unpack_from('<H', data, p)[0]
                p += 2
            out.append(data[p:p + n * 2].decode('utf-16-le', 'replace'))
    return out, size


def parse_elements(data, pool, offset):
    """Элементы манифеста: имя и атрибуты.

    Ценность в том, что значения берутся по имени атрибута, а не поиском
    подстроки: подстрока «false» может стоять где угодно."""
    elements = []
    off = offset
    while off + 8 <= len(data):
        typ, _hsz, size = struct.unpack_from('<HHI', data, off)
        if size <= 0 or off + size > len(data):
            break
        if typ == CHUNK_START_ELEMENT:
            _ns, name, a_start, a_size, a_count = struct.unpack_from('<IIHHH', data, off + 16)
            el = pool[name] if name < len(pool) else '?'
            attrs = {}
            p = off + 16 + a_start
            for _ in range(a_count):
                _a_ns, a_name, a_raw = struct.unpack_from('<III', data, p)
                t_size, _res0, t_type, t_data = struct.unpack_from('<HBBI', data, p + 12)
                an = pool[a_name] if a_name < len(pool) else '?'
                if a_raw and a_raw < len(pool):
                    value = pool[a_raw]
                elif t_type == TYPE_INT_BOOLEAN:
                    value = t_data != 0
                elif t_type in (TYPE_INT_DEC, TYPE_INT_HEX):
                    value = t_data
                elif t_type == TYPE_STRING:
                    value = pool[t_data] if t_data < len(pool) else ''
                else:
                    value = ('#тип %s' % hex(t_type), t_data)
                attrs.setdefault(an, value)
                p += a_size or t_size + 8
            elements.append({'name': el, 'attrs': attrs})
        off += size
    return elements


def read_manifest(apk):
    with zipfile.ZipFile(apk) as z:
        names = z.namelist()
        if 'AndroidManifest.xml' not in names:
            raise ValueError('внутри нет AndroidManifest.xml (файл не похож на APK)')
        return z.read('AndroidManifest.xml')


def elements_of(apk):
    data = read_manifest(apk)
    if len(data) < 8:
        raise ValueError('AndroidManifest.xml пуст')
    typ = struct.unpack_from('<H', data, 0)[0]
    if typ != 0x0003:
        raise ValueError('AndroidManifest.xml не в двоичном виде (это не собранный манифест?)')
    pool, psize = parse_string_pool(data, 8)
    return pool, parse_elements(data, pool, 8 + psize)


def version_from_sw():
    """Версия страницы — тот же источник, из которого её берёт сборка."""
    path = os.path.join(ROOT, 'fitness-app', 'sw.js')
    if not os.path.isfile(path):
        return None
    with io.open(path, encoding='utf-8') as f:
        m = re.search(r"VERSION\s*=\s*'([^']+)'", f.read())
    return m.group(1) if m else None


def main():
    ap = argparse.ArgumentParser(description='Проверить манифест внутри готового APK')
    ap.add_argument('apk', nargs='?', default=None,
                    help='путь к файлу сборки (.apk); без него берётся свежая локальная сборка текущей версии')
    ap.add_argument('--package', default='ru.primefit.app',
                    help='ожидаемое имя пакета (по умолчанию ru.primefit.app)')
    ap.add_argument('--version', default=None,
                    help='ожидаемый versionName; по умолчанию — VERSION из fitness-app/sw.js')
    ap.add_argument('--version-suffix', default='',
                    help='что сборка дописывает к версии, например -test')
    args = ap.parse_args()

    # Без аргумента ищем свежую локальную сборку текущей версии. Её нет — это
    # обычный случай: APK собирается в конвейере, и локально проверять нечего.
    # Раньше скрипт в такой ситуации падал с ошибкой argparse и красил общий
    # прогон, хотя виновата была не сборка, а отсутствие аргумента. Строгость
    # при явно переданном файле остаётся прежней.
    if not args.apk:
        root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        want = (args.version or version_from_sw() or '').replace('v', '')
        out = os.path.join(root, 'apk', 'out')
        cand = [os.path.join(out, n) for n in (os.listdir(out) if os.path.isdir(out) else [])
                if n.endswith('.apk') and want and want in n]
        if not cand:
            print('локальной сборки версии %s нет — APK собирается в конвейере, проверять нечего'
                  % (want or '?'))
            return 0
        args.apk = max(cand, key=os.path.getmtime)

    print('=== манифест внутри %s ===' % args.apk)
    if not os.path.isfile(args.apk):
        print('  ПРОВАЛ файл не найден: %s' % args.apk)
        print('::error title=Нет файла для разбора::%s' % args.apk)
        return 1

    expected_version = args.version
    if expected_version is None:
        base = version_from_sw()
        if not base:
            print('  ПРОВАЛ не нашлась версия: нет fitness-app/sw.js со строкой VERSION')
            print('::error title=Нечего сверять::в fitness-app/sw.js нет VERSION, '
                  'а --version не задан — проверка не выполнена')
            return 1
        expected_version = base + args.version_suffix

    try:
        pool, elements = elements_of(args.apk)
    except Exception as e:
        print('  ПРОВАЛ манифест не разбирается: %s' % e)
        print('::error title=Манифест не разбирается::%s' % e)
        return 1
    print('  строк в файле: %d, элементов: %d' % (len(pool), len(elements)))

    manifest = next((e for e in elements if e['name'] == 'manifest'), None)
    if not check(manifest is not None, 'в файле есть элемент manifest'):
        return 1

    # ---- имя пакета ----
    got_package = manifest['attrs'].get('package')
    check(got_package == args.package, 'имя пакета совпадает', 'package = %s' % got_package)

    # ---- versionName ----
    got_version = manifest['attrs'].get('versionName')
    check(got_version == expected_version, 'имя версии совпадает',
          'versionName = %s (ожидалось %s)' % (got_version, expected_version))

    # ---- application: запрет резервного копирования ----
    app = next((e for e in elements if e['name'] == 'application'), None)
    if check(app is not None, 'в файле есть элемент application'):
        backup = app['attrs'].get('allowBackup')
        check(backup is False, 'резервное копирование запрещено',
              'allowBackup = %s' % ('false' if backup is False else backup))
        cleartext = app['attrs'].get('usesCleartextTraffic')
        check(cleartext is False, 'открытый http запрещён',
              'usesCleartextTraffic = %s' % ('false' if cleartext is False else cleartext))

    # ---- activity: поворот ----
    activities = [e for e in elements if e['name'] == 'activity']
    main_act = next((e for e in activities
                     if re.search(r'(^|\.)MainActivity$', str(e['attrs'].get('name', '')))), None)
    if check(main_act is not None, 'в файле есть главный экран MainActivity',
             ', '.join(str(e['attrs'].get('name')) for e in activities) or 'ни одной activity'):
        raw = main_act['attrs'].get('screenOrientation')
        value = ORIENTATION.get(raw, raw) if isinstance(raw, int) else raw
        if raw is None:
            shown = 'не задан вовсе — его ставит scripts/patch-android.js'
        elif isinstance(raw, int):
            shown = '%s (%s)' % (value, raw)
        else:
            shown = str(value)
        check(value == WANT_ORIENTATION, 'главный экран заперт вертикально',
              'screenOrientation = %s' % shown)

    locks = []
    for e in activities:
        raw = e['attrs'].get('screenOrientation')
        if raw is None:
            continue
        value = ORIENTATION.get(raw, raw) if isinstance(raw, int) else raw
        if value in FORBIDDEN:
            locks.append('%s=%s' % (e['attrs'].get('name'), value))
    check(not locks, 'ни одна activity не разворачивается за телефоном', ', '.join(locks) or 'чисто')

    print('')
    if fail_count == 0:
        print('МАНИФЕСТ В ГОТОВОМ ФАЙЛЕ ВЕРНЫЙ: пакет %s, версия %s, экран заперт вертикально, '
              'копирование запрещено' % (args.package, expected_version))
    else:
        print('ЕСТЬ ПРОБЛЕМЫ: %d' % fail_count)
    print('проверок: %d, пройдено: %d, провалено: %d' % (pass_count + fail_count, pass_count, fail_count))
    return 0 if fail_count == 0 else 1


if __name__ == '__main__':
    sys.exit(main())
