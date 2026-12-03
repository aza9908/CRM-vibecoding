"""Orzu Medical · lesson 4 — the project on GitHub (simple, bilingual ru/uz).

Generates orzu-4.json next to this file. The participant list is the same as
in lesson 3 (orzu-3.json), plus «another participant».
"""
import json, os

HERE = os.path.dirname(os.path.abspath(__file__))
prev = json.load(open(os.path.join(HERE, 'orzu-3.json')))
board3 = next(b for b in prev['blocks'] if b['type'] == 'status_board')
who = json.loads(json.dumps(board3['options']['fields'][0]))
who['choices'].append({'value': 'other', 'label': 'Другой участник · Boshqa ishtirokchi'})

def sec(t): return {'type': 'text', 'blockRole': 'section', 'content': t}
def text(t, role='task', icon=None):
    b = {'type': 'text', 'blockRole': role, 'content': t}
    if icon: b['options'] = {'icon': icon}
    return b
def check(t, items, required=True):
    return {'type': 'checklist', 'blockRole': 'task', 'content': t, 'options': {'items': items, 'required': required, 'icon': 'checklist'}}
def inp(t, icon='pen', required=False):
    return {'type': 'input_text', 'blockRole': 'exercise', 'content': t, 'options': {'icon': icon, 'required': required}}
def sel(t, choices, icon='question'):
    return {'type': 'input_select', 'blockRole': 'exercise', 'content': t, 'options': {'icon': icon, 'choices': choices}}

YES = [{'value': 'yes', 'label': '✓ Сделал · Qildim', 'tone': 'ok'}, {'value': 'no', 'label': 'Ещё нет · Hali yoʻq', 'tone': 'bad'}]

board = {
    'type': 'status_board', 'blockRole': 'task',
    'content': '**Где я сейчас · Hozir qayerdaman**\nВыберите себя и ставьте галочки по мере выполнения. Тренер видит таблицу сразу. Oʻzingizni tanlang va bajarganingiz sari belgilang. Trener jadvalni darhol koʻradi.',
    'options': {
        'self': True, 'required': True, 'icon': 'checklist', 'rowField': 'who', 'summaryField': 'now',
        'fields': [
            who,
            {'key': 'github', 'title': 'Аккаунт GitHub открыл · GitHub akkaunt ochdim', 'kind': 'choice', 'choices': YES},
            {'key': 'repo', 'title': 'Репозиторий создал · Repozitoriy yaratdim', 'kind': 'choice', 'choices': YES},
            {'key': 'upload', 'title': 'Проект загрузил · Loyihani yukladim', 'kind': 'choice', 'choices': YES},
            {'key': 'access', 'title': 'Доступ Бехрузу дал · Behruzga ruxsat berdim', 'kind': 'choice', 'choices': YES},
            {'key': 'now', 'title': 'Что делаю сейчас · Hozir nima qilyapman', 'kind': 'choice', 'choices': [
                {'value': 'done', 'label': 'Всё готово · Hammasi tayyor', 'tone': 'ok'},
                {'value': 'doing', 'label': 'Делаю · Qilyapman', 'tone': 'warn'},
                {'value': 'stuck', 'label': 'Застрял, нужна помощь · Yordam kerak', 'tone': 'bad'},
            ]},
            {'key': 'blocker', 'title': 'Где застрял · Qayerda qiyin', 'kind': 'text'},
        ],
    },
}

PROMPT_RU = ('ПРОМПТ · Загрузить проект на GitHub\n'
             'Вот ссылка на мой репозиторий на GitHub: [вставьте ссылку]. Загрузи в него весь мой проект из этой папки. '
             'Перед загрузкой проверь, что пароли, ключи и файл .env не попадут на GitHub. '
             'Если нужно войти в GitHub — скажи, что нажать. В конце дай ссылку и скажи, какие файлы загружены.')
PROMPT_UZ = ('PROMPT · Loyihani GitHubga yuklash\n'
             'Mana GitHubdagi repozitoriyim havolasi: [havolani qoʻying]. Shu papkadagi butun loyihamni unga yukla. '
             'Yuklashdan oldin parollar, kalitlar va .env fayli GitHubga tushmasligini tekshir. '
             'GitHubga kirish kerak boʻlsa — nimani bosishni ayt. Oxirida havolani ber va qaysi fayllar yuklanganini ayt.')

blocks = [
    # ── Блок 1 · трекинг ──
    sec('1 · Где я сейчас · Hozir qayerdaman'),
    {'type': 'image', 'imageUrl': '/workbook/orzu4/oz4-01.9329488f76.w2560.jpg', 'content': 'Урок 4 · Проект на GitHub: обсуждение, проверка прогресса, загрузка', 'blockRole': 'slide'},
    {'type': 'text', 'blockRole': 'welcome', 'content':
        'Приветствуем, {{name}}! · Xush kelibsiz!\nOrzu Medical × AIRL · урок 4\n\n'
        'Сегодня у каждого проект будет на GitHub, чтобы Бехруз перенёс его на сервер клиники.\n'
        'Bugun har birimizning loyihamiz GitHubda boʻladi — Behruz uni klinika serveriga koʻchiradi.\n\n'
        '**Отметьте в таблице ниже, что уже сделано. Сделали шаг на уроке — вернитесь и поставьте галочку.**\n'
        '**Quyidagi jadvalda nima qilinganini belgilang. Darsda qadam bajarsangiz — qaytib belgilang.**'},
    {'type': 'image', 'imageUrl': '/workbook/orzu4/oz4-02.fc80fc108a.w2560.jpg', 'content': 'Шаг 1 · Обсуждение: что получилось с GitHub, 1 минута на человека', 'blockRole': 'slide'},
    {'type': 'image', 'imageUrl': '/workbook/orzu4/oz4-03.bdab0baddd.w2560.jpg', 'content': 'Шаг 2 · Проверка прогресса: поставьте галочки в таблице', 'blockRole': 'slide'},
    board,
    inp('**Ссылка на мой репозиторий · Repozitoriyim havolasi**\nСкопируйте из браузера, например github.com/имя/проект. Brauzerdan nusxalang.', 'rocket', True),

    # ── Блок 2 · делаем ──
    sec('2 · Делаем по шагам · Qadamma-qadam qilamiz'),
    {'type': 'image', 'imageUrl': '/workbook/orzu4/oz4-04.e12d9f7ba4.w2560.jpg', 'content': 'Шаг 3 · Загружаем на GitHub: 4 шага', 'blockRole': 'slide'},
    text('**Шаг 1 · Аккаунт GitHub · GitHub akkaunt**\n'
         'github.com → **Sign up** → почта, пароль, имя латиницей → код из письма. Запишите логин и пароль.\n'
         'github.com → **Sign up** → pochta, parol, lotincha nom → xatdagi kod. Login va parolni yozib qoʻying.\n\n'
         '**Шаг 2 · Репозиторий · Repozitoriy**\n'
         '**+** вверху справа → **New repository** → имя латиницей (например orzu-lms) → **Private** → **Create repository**.\n'
         '**+** yuqori oʻngda → **New repository** → lotincha nom → **Private** → **Create repository**.\n\n'
         '**Шаг 3 · Ссылка → Claude Code · Havola → Claude Code**\n'
         'Скопируйте ссылку на странице репозитория (значок 📋). Откройте папку проекта в VS Code, вставьте промпт в Claude, замените [ссылку] на свою и отправьте.\n'
         'Repozitoriy sahifasidan havolani nusxalang. VS Code da loyiha papkasini oching, promptni Claude ga qoʻying, havolani almashtiring va yuboring.\n\n'
         + PROMPT_RU + '\n\n' + PROMPT_UZ + '\n\n'
         '**Шаг 4 · Проверка · Tekshirish**\n'
         'Обновите страницу репозитория: файлы проекта видны, файла .env нет. Claude просит войти — войдите и нажмите **Authorize**.\n'
         'Sahifani yangilang: fayllar koʻrinadi, .env yoʻq. Kirish soʻralsa — kiring va **Authorize** ni bosing.\n\n'
         '**Шаг 5 · Доступ Бехрузу · Behruzga ruxsat**\n'
         '**Settings → Collaborators → Add people** → логин Бехруза (в чате урока) и **aza9908**.\n'
         '**Settings → Collaborators → Add people** → Behruz logini (dars chatida) va **aza9908**.\n\n'
         'Ошибка? Скопируйте её целиком в Claude и напишите «исправь». Xato boʻlsa — Claude ga yuboring va «tuzat» deb yozing.', icon='tools'),
    text('**После каждого шага вернитесь в блок 1 и поставьте галочку ✓**\n**Har bir qadamdan keyin 1-blokka qaytib belgilang ✓**', icon='checklist'),
    {'type': 'image', 'imageUrl': '/workbook/orzu4/oz4-05.f7eee6e02e.w2560.jpg', 'content': 'Дальше · Сервер клиники: VPS, свой адрес, репозиторий ai-projects, правила по данным', 'blockRole': 'slide'},
    text('**Дальше: проект на сервере клиники · Keyingi qadam: loyiha klinika serverida**\n\n'
         'Когда проект на GitHub, **Бехруз поможет перенести его на сервер клиники**. Loyiha GitHubda boʻlgach, **Behruz uni klinika serveriga koʻchirishga yordam beradi**.\n\n'
         '**Сервер уже есть · Server tayyor**\n'
         'VPS: 8 vCPU, около 32 ГБ RAM, диск 296 GiB, Debian 13. Работают Docker, Compose, Coolify, Traefik и HTTPS.\n'
         'VPS: 8 vCPU, ~32 GB RAM, 296 GiB disk, Debian 13. Docker, Compose, Coolify, Traefik va HTTPS ishlaydi.\n\n'
         '**Свой адрес · Oʻz manzili**\n'
         'Домен orzumedical.uz: каждому проекту можно выделить поддомен. Сервер уже обслуживает рабочие системы клиники, поэтому ресурсы на 14 проектов Бехруз рассчитает отдельно.\n'
         'orzumedical.uz domeni: har bir loyihaga subdomen ajratish mumkin. Server klinikaning ishchi tizimlariga ham xizmat qiladi, resurslarni Behruz alohida hisoblaydi.\n\n'
         '**Репозиторий клиники · Klinika repozitoriysi**\n'
         'Предлагается приватный репозиторий ai-projects под владением клиники: отдельная папка на каждый проект, изменения через pull request, у участников права write.\n'
         'Klinikaga tegishli yopiq ai-projects repozitoriysi: har bir loyihaga alohida papka, oʻzgarishlar pull request orqali, ishtirokchilarda write huquqi.\n\n'
         '**Как запускается · Qanday ishga tushadi**\n'
         'Запуск на стороне клиники через Coolify/Compose: у каждого проекта своё приложение и свои лимиты. Пароли и ключи хранятся на сервере, не в GitHub.\n'
         'Klinika tomonida Coolify/Compose orqali: har bir loyihaga alohida ilova va limitlar. Parol va kalitlar serverda saqlanadi, GitHubda emas.\n\n'
         '**Данные · Maʼlumotlar**\n'
         'Учимся на синтетических или обезличенных данных. Реальные данные пациентов и внешние AI-сервисы — только после согласования с ответственным лицом клиники. Для общей аналитики (DWH) — отдельная база PostgreSQL и доступ только для чтения.\n'
         'Sintetik yoki anonimlashtirilgan maʼlumotlarda oʻrganamiz. Bemorlarning haqiqiy maʼlumotlari va tashqi AI-xizmatlar — faqat klinikaning masʼul shaxsi bilan kelishilgandan keyin.', icon='handshake'),
]

spec = {
    'title': 'Урок 4 · Проект на GitHub: 4 простых шага · 4-dars · Loyiha GitHubda: 4 oddiy qadam',
    'replaces': [],
    'category': prev['category'],
    'blocks': blocks,
}
json.dump(spec, open(os.path.join(HERE, 'orzu-4.json'), 'w'), ensure_ascii=False, indent=1)
print('orzu-4', len(blocks))
