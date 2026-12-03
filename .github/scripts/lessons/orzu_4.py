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

def card(title, why, todo, icon='tools', extra=None):
    """One small workbook card: a title, one line of why, and «Что сделать» steps."""
    body = '**' + title + '**\n' + why + '\n\n**Что сделать · Nima qilish kerak**\n' + '\n'.join(f'{i}. {t}' for i, t in enumerate(todo, 1))
    if extra:
        body += '\n\n' + extra
    return text(body, icon=icon)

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
    card('Шаг 1 · Аккаунт GitHub · GitHub akkaunt',
         'Есть аккаунт — пропустите шаг. Akkaunt boʻlsa — oʻtkazib yuboring.',
         ['Откройте github.com и нажмите **Sign up** · github.com → **Sign up**',
          'Почта, пароль, имя латиницей · Pochta, parol, lotincha nom',
          'Введите код из письма GitHub · Xatdagi kodni kiriting',
          'Запишите логин и пароль · Login va parolni yozib qoʻying'], 'tools'),
    card('Шаг 2 · Репозиторий · Repozitoriy',
         'Пустая «папка» для проекта на GitHub. GitHubda loyiha uchun boʻsh «papka».',
         ['**+** вверху справа → **New repository** · **+** yuqori oʻngda → **New repository**',
          'Имя латиницей, например orzu-lms · Lotincha nom, masalan orzu-lms',
          'Выберите **Private** · **Private** ni tanlang',
          'Нажмите **Create repository** · **Create repository** ni bosing'], 'tools'),
    card('Шаг 3 · Ссылка → Claude Code · Havola → Claude Code',
         'Claude сам загрузит проект по ссылке. Claude havola orqali loyihani oʻzi yuklaydi.',
         ['Скопируйте ссылку на странице репозитория (значок 📋) · Havolani nusxalang',
          'VS Code → **File → Open Folder** → папка проекта · Loyiha papkasini oching',
          'Нажмите **Copy** у промпта ниже, вставьте в Claude, вместо [ссылки] — свою · Promptni nusxalang, havolani almashtiring',
          'Отправьте · Yuboring'], 'tools',
         extra=PROMPT_RU + '\n\n' + PROMPT_UZ),
    card('Шаг 4 · Проверка · Tekshirish',
         'Убедимся, что проект на GitHub и секретов там нет. Loyiha GitHubda va sirlar yoʻqligiga ishonch hosil qilamiz.',
         ['Claude просит войти — войдите и нажмите **Authorize** · Kirish soʻralsa — **Authorize**',
          'Обновите страницу репозитория: файлы видны · Sahifani yangilang: fayllar koʻrinadi',
          'Файла **.env** в списке нет · **.env** fayli yoʻq',
          'Ошибка? Скопируйте её в Claude и напишите «исправь» · Xato boʻlsa — Claude ga yuboring: «tuzat»'], 'checklist'),
    card('Шаг 5 · Доступ Бехрузу · Behruzga ruxsat',
         'Бехруз сможет перенести проект на сервер клиники. Behruz loyihani klinika serveriga koʻchira oladi.',
         ['**Settings → Collaborators → Add people** · **Settings → Collaborators → Add people**',
          'Логин Бехруза (в чате урока) → **Add** · Behruz logini (dars chatida) → **Add**',
          'Так же добавьте **aza9908** · **aza9908** ni ham qoʻshing'], 'handshake'),
    text('**✓ После каждого шага — галочка в блоке 1**\n**✓ Har bir qadamdan keyin — 1-blokda belgi**', icon='checklist'),

    {'type': 'image', 'imageUrl': '/workbook/orzu4/oz4-05.f7eee6e02e.w2560.jpg', 'content': 'Дальше · Сервер клиники: VPS, свой адрес, репозиторий ai-projects, правила по данным', 'blockRole': 'slide'},
    card('Дальше · Бехруз поможет · Behruz yordam beradi',
         'Когда проект на GitHub, Бехруз переносит его на сервер клиники. Loyiha GitHubda boʻlgach, Behruz uni klinika serveriga koʻchiradi.',
         ['Проект на GitHub и доступ Бехрузу дан · Loyiha GitHubda, Behruzga ruxsat berilgan',
          'Ждите сообщения Бехруза в чате группы · Guruh chatida Behruz xabarini kuting'], 'handshake'),
    card('Сервер клиники · Klinika serveri',
         'VPS: 8 vCPU, около 32 ГБ RAM, диск 296 GiB, Debian 13. Работают Docker, Compose, Coolify, Traefik и HTTPS. Сервер уже обслуживает рабочие системы клиники, поэтому ресурсы на 14 проектов Бехруз рассчитает отдельно.',
         ['Ничего делать не нужно — сервер готов · Hech narsa qilish shart emas — server tayyor'], 'database'),
    card('Свой адрес · Oʻz manzili',
         'Каждому проекту можно выделить поддомен orzumedical.uz. Har bir loyihaga orzumedical.uz subdomeni ajratiladi.',
         ['Придумайте короткое имя для адреса, например lms.orzumedical.uz · Manzil uchun qisqa nom oʻylang'], 'rocket'),
    card('Репозиторий клиники ai-projects · Klinika repozitoriysi',
         'Приватный репозиторий под владением клиники: своя папка на каждый проект, изменения через pull request, у участников права write. Klinikaga tegishli yopiq repozitoriy: har loyihaga papka, oʻzgarishlar pull request orqali.',
         ['Примите приглашение в ai-projects, когда оно придёт на почту · Taklif pochtaga kelganda qabul qiling'], 'tools'),
    card('Как запускается · Qanday ishga tushadi',
         'Запуск на стороне клиники через Coolify/Compose: у каждого проекта своё приложение и лимиты. Klinika tomonida Coolify/Compose orqali, har loyihaga alohida ilova va limitlar.',
         ['Пароли и ключи не кладите в GitHub — они хранятся на сервере · Parol va kalitlarni GitHubga qoʻymang — ular serverda'], 'alert'),
    card('Данные · Maʼlumotlar',
         'Учимся на синтетических или обезличенных данных. Для общей аналитики (DWH) — отдельная база PostgreSQL и доступ только для чтения. Sintetik yoki anonim maʼlumotlarda oʻrganamiz.',
         ['Реальные данные пациентов не загружайте · Bemorlarning haqiqiy maʼlumotlarini yuklamang',
          'Реальные данные и внешние AI-сервисы — только после согласования с ответственным лицом клиники · Faqat masʼul shaxs bilan kelishib'], 'alert'),
]

spec = {
    'title': 'Урок 4 · Проект на GitHub: 4 простых шага · 4-dars · Loyiha GitHubda: 4 oddiy qadam',
    'replaces': [],
    'category': prev['category'],
    'blocks': blocks,
}
json.dump(spec, open(os.path.join(HERE, 'orzu-4.json'), 'w'), ensure_ascii=False, indent=1)
print('orzu-4', len(blocks))
