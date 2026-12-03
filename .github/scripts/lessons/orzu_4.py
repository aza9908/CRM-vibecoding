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

YES = [{'value': 'yes', 'label': 'Сделал · Qildim', 'tone': 'ok'}, {'value': 'no', 'label': 'Нет · Yoʻq', 'tone': 'bad'}]

board = {
    'type': 'status_board', 'blockRole': 'task',
    'content': '**Домашка: 4 шага · Uy vazifasi: 4 qadam**\nОтметьте у себя честно. Тренер сразу видит общую таблицу и может скачать её файлом. Oʻzingizda halol belgilang: trener umumiy jadvalni darhol koʻradi.',
    'options': {
        'self': True, 'required': True, 'icon': 'checklist', 'rowField': 'who', 'summaryField': 'done',
        'fields': [
            who,
            {'key': 's1', 'title': '1 · Аккаунт GitHub · GitHub akkaunti', 'kind': 'choice', 'choices': YES},
            {'key': 's2', 'title': '2 · Репозиторий создан · Repozitoriy yaratildi', 'kind': 'choice', 'choices': YES},
            {'key': 's3', 'title': '3 · Ссылка дана Claude Code · Havola Claude Code ga berildi', 'kind': 'choice', 'choices': YES},
            {'key': 's4', 'title': '4 · Проект загружен · Loyiha yuklandi', 'kind': 'choice', 'choices': YES},
            {'key': 'done', 'title': 'Итог · Yakun', 'kind': 'choice', 'choices': [
                {'value': 'all', 'label': 'Всё готово · Hammasi tayyor', 'tone': 'ok'},
                {'value': 'part', 'label': 'Частично · Qisman', 'tone': 'warn'},
                {'value': 'none', 'label': 'Не начинал · Boshlamadim', 'tone': 'bad'},
            ]},
            {'key': 'blocker', 'title': 'Где застрял · Qayerda qiyin boʻldi', 'kind': 'text'},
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
PROMPT_SAVE = ('ПРОМПТ · Сохранить изменения на GitHub\n'
               'Сохрани все мои изменения на GitHub и коротко напиши, что изменилось.')

blocks = [
    sec('Статус · Holat · 15 минут'),
    {'type': 'text', 'blockRole': 'welcome', 'content':
        'Приветствуем, {{name}}! · Xush kelibsiz!\nOrzu Medical × AIRL · урок 4 · 90 минут\n\n'
        '**Что сегодня · Bugun nima qilamiz**\n\n'
        'Сегодня у каждого проект будет на GitHub. Это нужно, чтобы Бехруз перенёс ваши проекты на сервер клиники.\n'
        'Bugun har birimizning loyihamiz GitHubda boʻladi. Bu Behruz loyihalaringizni klinika serveriga koʻchirishi uchun kerak.\n\n'
        '**План · Reja**\n\n'
        '1. Проверяем домашку: 4 шага · Uy vazifasini tekshiramiz · 15 мин\n\n'
        '2. Делаем 4 шага вместе, по одному · 4 qadamni birga, bittadan qilamiz · 50 мин\n\n'
        '3. Доступ для Бехруза и демо · Behruz uchun ruxsat va demo · 20 мин\n\n'
        '4. Что дальше · Keyingi qadamlar · 5 мин'},
    text('**Домашка с прошлого урока · Oʻtgan darsdagi uy vazifasi**\n\n'
         '1. Зарегистрироваться на GitHub — github.com. GitHubda roʻyxatdan oʻtish.\n\n'
         '2. Создать новый репозиторий для своего проекта и дать ему название. Loyiha uchun yangi repozitoriy yaratish va nom berish.\n\n'
         '3. Скопировать ссылку на репозиторий и отправить её Claude Code. Repozitoriy havolasini nusxalab Claude Code ga yuborish.\n\n'
         '4. Загрузить проект в этот репозиторий. Loyihani shu repozitoriyga yuklash.\n\n'
         'Ниже отметьте, что получилось. Сделали не всё — не страшно, сегодня доделаем вместе.\n'
         'Quyida nima chiqqanini belgilang. Hammasi boʻlmagan boʻlsa — qoʻrqmang, bugun birga tugatamiz.', icon='checklist'),
    board,
    inp('**Ссылка на мой репозиторий · Repozitoriyim havolasi**\nСкопируйте из браузера. Например: github.com/имя/проект. Brauzerdan nusxalang.', 'rocket', True),

    sec('4 шага вместе · 4 qadam birga · 50 минут'),
    text('**Шаг 1 · Аккаунт GitHub · GitHub akkaunti** · 10 минут\n\nЕсть аккаунт — пропустите шаг. Akkaunt boʻlsa — oʻtkazib yuboring.\n\n'
         '1. Откройте github.com и нажмите **Sign up**. github.com ni oching va **Sign up** ni bosing.\n\n'
         '2. Введите рабочую почту, придумайте пароль и имя пользователя (латиницей, например feruza-orzu). Ish pochtasi, parol va foydalanuvchi nomi (lotincha).\n\n'
         '3. Откройте почту и введите код из письма GitHub. Pochtadagi GitHub kodini kiriting.\n\n'
         '4. Запишите логин и пароль в надёжное место. Login va parolni ishonchli joyga yozib qoʻying.', icon='tools'),
    check('**Шаг 1 готов · 1-qadam tayyor**', ['Я вошёл в github.com · github.com ga kirdim']),
    text('**Шаг 2 · Новый репозиторий · Yangi repozitoriy** · 10 минут\n\n'
         '1. На github.com нажмите **+** вверху справа → **New repository**. Yuqori oʻng burchakda **+** → **New repository**.\n\n'
         '2. **Repository name** — название проекта латиницей через дефис, например orzu-lms или gemba-walk. Loyiha nomi lotincha, defis bilan.\n\n'
         '3. Выберите **Private** — проект видят только те, кому вы дадите доступ. **Private** ni tanlang.\n\n'
         '4. Галочки ниже НЕ ставьте. Нажмите **Create repository**. Pastdagi belgilarni qoʻymang. **Create repository** ni bosing.', icon='tools'),
    check('**Шаг 2 готов · 2-qadam tayyor**', ['Репозиторий создан, он Private · Repozitoriy yaratildi, Private']),
    text('**Шаг 3 · Ссылка → Claude Code · Havola → Claude Code** · 15 минут\n\n'
         '1. На странице нового репозитория скопируйте ссылку: значок 📋 рядом с адресом https://github.com/… Yangi repozitoriy sahifasida havolani nusxalang.\n\n'
         '2. Откройте VS Code → **File → Open Folder** → папка вашего проекта (там, где MVP). VS Code da loyiha papkasini oching.\n\n'
         '3. Откройте панель Claude справа, нажмите «Копировать» у промпта ниже, вставьте, замените [вставьте ссылку] на свою ссылку и отправьте. Claude panelini oching, promptni nusxalang, havolani qoʻying va yuboring.\n\n'
         + PROMPT_RU + '\n\n' + PROMPT_UZ, icon='tools'),
    text('**Шаг 4 · Проект на GitHub · Loyiha GitHubda** · 15 минут\n\n'
         '1. Claude сам загрузит проект. Если он попросит войти в GitHub — откроется браузер: войдите и нажмите **Authorize**. Claude oʻzi yuklaydi. GitHubga kirish soʻralsa — brauzerda kiring va **Authorize** ni bosing.\n\n'
         '2. Обновите страницу репозитория в браузере. Должны появиться файлы вашего проекта. Brauzerda repozitoriy sahifasini yangilang: fayllar koʻrinishi kerak.\n\n'
         '3. Проверьте: файла **.env** в списке нет. **.env** fayli roʻyxatda yoʻqligini tekshiring.\n\n'
         'Ошибка? Скопируйте её текст целиком Claude и напишите «исправь». Xato boʻlsa — matnini toʻliq Claude ga yuboring va «tuzat» deb yozing.', icon='tools'),
    check('**Шаги 3 и 4 готовы · 3 va 4-qadam tayyor**', [
        'Ссылка отправлена Claude Code · Havola Claude Code ga yuborildi',
        'Файлы проекта видны на GitHub · Loyiha fayllari GitHubda koʻrinadi',
        'Файла .env на GitHub нет · .env fayli GitHubda yoʻq',
    ]),
    inp('**Где застряли? · Qayerda qiyin boʻldi?**\nШаг и что написал Claude. Qadam va Claude nima yozgani.', 'alert'),

    sec('Доступ и демо · Ruxsat va demo · 20 минут'),
    text('**Доступ для Бехруза и тренера · Behruz va trener uchun ruxsat** · 5 минут\n\n'
         'Бехруз перенесёт ваш проект на сервер клиники. Для этого ему нужен доступ. Behruz loyihangizni klinika serveriga koʻchiradi, unga ruxsat kerak.\n\n'
         '1. В репозитории: **Settings → Collaborators → Add people**. Repozitoriyda: **Settings → Collaborators → Add people**.\n\n'
         '2. Введите логин Бехруза (тренер напишет в чат урока) и **aza9908**, нажмите **Add**. Behruz loginini (trener chatga yozadi) va **aza9908** ni kiriting.', icon='handshake'),
    check('**Доступ дан · Ruxsat berildi**', ['Бехруз добавлен · Behruz qoʻshildi', 'aza9908 добавлен · aza9908 qoʻshildi']),
    text('**Демо · 30 секунд на человека · Demo · har biriga 30 soniya**\n\nВключите показ экрана и покажите страницу своего репозитория с файлами. Ekranni yoqing va repozitoriy sahifasini fayllar bilan koʻrsating.', icon='rocket'),

    sec('Что дальше · Keyingi qadamlar · 5 минут'),
    text('**Как работать дальше · Bundan keyin qanday ishlaymiz**\n\n'
         '1. Бехруз переносит проекты на сервер клиники. Behruz loyihalarni klinika serveriga koʻchiradi.\n\n'
         '2. После каждого изменения в проекте просите Claude сохранить его на GitHub. Har bir oʻzgarishdan keyin Claude dan GitHubga saqlashni soʻrang.\n\n'
         + PROMPT_SAVE, icon='checklist'),
    sel('**Мой проект готов к переносу на сервер клиники? · Loyiham klinika serveriga koʻchirishga tayyormi?**',
        ['Да, всё на GitHub · Ha, hammasi GitHubda', 'Почти, нужна помощь · Deyarli, yordam kerak', 'Нет, проект ещё не на GitHub · Yoʻq, hali GitHubda emas'], 'question'),
    check('**До следующего урока · Keyingi darsgacha**\nЗастряли? Пишите в чат группы сразу. Qiyin boʻlsa, guruh chatiga darhol yozing.', [
        'Проект на GitHub, доступ у Бехруза и aza9908 · Loyiha GitHubda, ruxsat berilgan',
        'Изменения сохраняю на GitHub через Claude · Oʻzgarishlarni Claude orqali GitHubga saqlayman',
    ], required=False),
]

spec = {
    'title': 'Урок 4 · Проект на GitHub: 4 простых шага · 4-dars · Loyiha GitHubda: 4 oddiy qadam',
    'category': prev['category'],
    'blocks': blocks,
}
json.dump(spec, open(os.path.join(HERE, 'orzu-4.json'), 'w'), ensure_ascii=False, indent=1)
print('orzu-4', len(blocks))
