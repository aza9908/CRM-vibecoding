"""Master Coffee · lesson 3 — how the company system is built (two blocks).

Generates master-coffee-3.json next to this file. Slides live in
apps/web/public/workbook/master-coffee/mc3-*.
"""
import json, os

HERE = os.path.dirname(os.path.abspath(__file__))
prev = json.load(open(os.path.join(HERE, 'master-coffee-2.json')))
board2 = next(b for b in prev['blocks'] if b['type'] == 'status_board')
dept = json.loads(json.dumps(board2['options']['fields'][0]))

SLIDES = {
    1: ('mc3-01.647315d5f6', 'Урок 3 · Как устроена наша система: статус, архитектура, своя часть'),
    2: ('mc3-02.1b1a73f6b0', 'Полтора часа: план урока'),
    3: ('mc3-03.87d5ac132b', 'Статус проекта: каждый пишет сам в LMS'),
    4: ('mc3-04.0160a9442e', 'Вся система на одном слайде: браузер, адрес, сервер, база, 1С'),
    5: ('mc3-05.98b4af1321', 'DNS: адрес, который ведёт к серверу компании'),
    6: ('mc3-06.dac1c9735b', 'Бэкенд и фронтенд: кто что делает'),
    7: ('mc3-07.24fff4b38e', 'Крон-воркеры: данные из 1С по расписанию в общую таблицу'),
    8: ('mc3-08.8d9cf12970', 'Роли: отдел × город'),
    9: ('mc3-09.2f19a6c45b', 'Данные идут дальше: продажи → склад → курьеры → баристы'),
    10: ('mc3-10.43a82d5ada', 'Каждый развивает и поддерживает свою часть системы'),
    11: ('mc3-11.3ae2d50b8c', 'Три упражнения на своём проекте'),
    12: ('mc3-12.9a89a13070', 'Демо и задачи до следующего урока'),
}

def slide(n):
    name, cap = SLIDES[n]
    return {'type': 'image', 'imageUrl': f'/workbook/master-coffee/{name}.w2560.jpg', 'content': cap, 'blockRole': 'slide'}
def sec(t): return {'type': 'text', 'blockRole': 'section', 'content': t}
def text(t, icon='tools'): return {'type': 'text', 'blockRole': 'task', 'content': t, 'options': {'icon': icon}}
def check(t, items, required=True):
    return {'type': 'checklist', 'blockRole': 'task', 'content': t, 'options': {'items': items, 'required': required, 'icon': 'checklist'}}
def inp(t, icon='pen', required=False):
    return {'type': 'input_text', 'blockRole': 'exercise', 'content': t, 'options': {'icon': icon, 'required': required}}
def test(t, choices, correct):
    return {'type': 'test', 'blockRole': 'exercise', 'content': t, 'options': {'icon': 'question', 'choices': choices, 'correctIndex': correct}}

board = {
    'type': 'status_board', 'blockRole': 'task',
    'content': '**Статус моего проекта**\nЗаполните свою строку сами. Тренер и руководитель сразу видят общую таблицу.',
    'options': {
        'self': True, 'required': True, 'icon': 'checklist', 'rowField': 'dept', 'summaryField': 'status',
        'fields': [
            dept,
            {'key': 'version', 'title': 'Версия программы', 'kind': 'text', 'placeholder': 'например, v0.1'},
            {'key': 'repo', 'title': 'В репозитории', 'kind': 'choice', 'choices': [
                {'value': 'no', 'label': 'Ещё нет', 'tone': 'muted'},
                {'value': 'branch', 'label': 'В моей ветке', 'tone': 'warn'},
                {'value': 'main', 'label': 'В main', 'tone': 'ok'}]},
            {'key': 'data1c', 'title': 'Данные из 1С', 'kind': 'choice', 'choices': [
                {'value': 'no', 'label': 'Пока тестовые', 'tone': 'muted'},
                {'value': 'try', 'label': 'Подключаю', 'tone': 'warn'},
                {'value': 'yes', 'label': 'Читает из 1С', 'tone': 'ok'}]},
            {'key': 'users', 'title': 'Кто из коллег пользуется', 'kind': 'text', 'placeholder': 'имена или «пока никто»'},
            {'key': 'status', 'title': 'Статус', 'kind': 'choice', 'choices': [
                {'value': 'plan', 'label': 'По плану', 'tone': 'ok'},
                {'value': 'risk', 'label': 'Есть риск', 'tone': 'warn'},
                {'value': 'late', 'label': 'Отстаёт', 'tone': 'bad'}]},
            {'key': 'done', 'title': 'Что сделано с прошлого урока', 'kind': 'text'},
            {'key': 'blocker', 'title': 'Что мешает прямо сейчас', 'kind': 'text'},
        ],
    },
}

def exercise(n, title, why, steps, prompt, done):
    body = (f'**Упражнение {n} · {title}**\n{why}\n\n**Что сделать**\n'
            + '\n'.join(f'{i}. {s}' for i, s in enumerate(steps, 1))
            + f'\n\nПРОМПТ · Упражнение {n}\n{prompt}\n\n**Готово, когда:** {done}')
    return text(body)

blocks = [
    # ── Блок 1 ──
    sec('1 · Статус проекта и как устроена система'),
    {'type': 'text', 'blockRole': 'welcome', 'content':
        'Приветствуем, {{name}}!\nMaster Coffee × AIRL · урок 3 · Как устроена наша система\n\n'
        '**Что сегодня**\n\n'
        'Каждый отдел строит свою часть одной системы компании. Сначала отмечаем статус своего проекта, '
        'потом разбираем, из чего состоит система, и находим в ней своё место.'},
    slide(1), slide(2), slide(3),
    inp('**Как дела.** Что получилось с прошлого урока и что мешает? Две-три строки.', 'pen', True),
    board,
    slide(4), slide(5), slide(6), slide(7),
    test('**Проверка · Данные.** Кто забирает данные из 1С и кладёт их в общую таблицу?',
         ['Сотрудник переносит руками раз в день', 'Крон-воркеры по расписанию, только чтение', 'Браузер сотрудника, когда он открывает сайт'], 1),
    slide(8), slide(9),
    test('**Проверка · Роли.** Почему сотрудник склада в Астане не видит клиентов отдела продаж Алматы?',
         ['У них разные адреса сайта', 'Бэкенд показывает данные по роли: отдел и город', 'Им нужно установить другую программу'], 1),
    slide(10),
    test('**Проверка · Своя часть.** Нужно поменять общее подключение к 1С в папке shared/. Как правильно?',
         ['Поменять прямо в main, чтобы быстрее', 'Через свою ветку и pull request с проверкой', 'Попросить каждый отдел поменять у себя'], 1),

    # ── Блок 2 ──
    sec('2 · Своя часть системы: упражнения и демо'),
    slide(11),
    exercise(1, 'Моя часть на схеме',
             'Видно, где ваш отдел в общей системе.',
             ['Откройте общий репозиторий master-coffee в VS Code', 'Нажмите «Копировать», вставьте в Claude Code, замените слова в квадратных скобках и отправьте'],
             'Я из отдела [мой отдел], город [город]. Посмотри мою папку в репозитории и нарисуй схему в файле SYSTEM.md в моей папке: '
             'какие данные мой отдел берёт из общей таблицы (из 1С), что мой отдел добавляет сам, и какому отделу передаёт дальше. '
             'Покажи схему и объясни простыми словами.',
             'В вашей папке есть SYSTEM.md со схемой: беру → добавляю → передаю.'),
    check('**Упражнение 1 готово**', ['SYSTEM.md со схемой моей части готов']),
    exercise(2, 'Роли и доступ',
             'Бэкенд должен знать, кто в вашем отделе что видит и что меняет.',
             ['В том же чате нажмите «Копировать» и отправьте', 'Проверьте таблицу: всё ли верно для вашего отдела'],
             'Добавь в SYSTEM.md раздел «Роли»: таблица, кто в моём отделе что видит и что может менять, отдельно для Алматы и Астаны. '
             'Спроси меня, если не знаешь, какие роли есть в отделе. Ничего не меняй в папке shared/.',
             'В SYSTEM.md есть таблица ролей по городам.'),
    check('**Упражнение 2 готово**', ['Таблица ролей моего отдела готова']),
    exercise(3, 'Передача дальше',
             'Договариваемся с соседним отделом, что именно передаём.',
             ['Нажмите «Копировать», вставьте, замените слова в скобках и отправьте', 'Создайте pull request и отправьте ссылку в чат урока'],
             'Добавь в SYSTEM.md раздел «Передача»: что мой отдел передаёт отделу [соседний отдел] — какие поля, какой статус и когда. '
             'Например: заказ собран → курьер видит адрес и время. Затем сохрани изменения в моей ветке и открой pull request.',
             'Pull request открыт, ссылка в чате.'),
    check('**Упражнение 3 готово**', ['Раздел «Передача» готов, pull request открыт']),
    inp('**Моя часть системы.** Одна строка: что беру · что добавляю · кому передаю.', 'rocket', True),
    inp('**Где застряли?** Какое упражнение и что ответил Claude. Тренер поможет в чате.', 'alert'),
    slide(12),
    text('**Демо · 2 минуты на отдел**\n\n1. Схема: что беру, что добавляю, кому передаю.\n\n2. Роли вашего отдела по городам.\n\n3. Одна передача соседнему отделу.', 'rocket'),
    check('**До следующего урока**\nКаждый день пишите в чат три строки: что сделал, что сделаю, что мешает.', [
        'Схема и роли — в своей папке, pull request влит',
        'Договорился с соседним отделом о передаче',
        'Показал свою часть 2–3 коллегам и записал замечания',
    ], required=False),
]

spec = {'title': 'Урок 3 Master Coffee · Как устроена наша система', 'category': prev['category'], 'blocks': blocks}
json.dump(spec, open(os.path.join(HERE, 'master-coffee-3.json'), 'w'), ensure_ascii=False, indent=1)
print('master-coffee-3', len(blocks))
