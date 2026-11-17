# aitole-mcp

MCP-сервер для [Aitole API](https://aitole.kz/docs/): приём Kaspi Pay из ИИ-ассистента.
Claude, Cursor и другие MCP-клиенты получают инструменты, чтобы выставить QR или счёт
на телефон, создать постоянную ссылку на оплату или регулярный счёт, изменить, отключить
или поставить их на паузу, проверить статус, посмотреть журнал событий и сделать возврат.

Aitole — REST API поверх аккаунта мерчанта в Kaspi Pay. Все суммы — целые тенге,
телефон — в формате E.164 (`+77001234567`). Оплата подтверждена только статусом
операции `paid`: созданный QR или счёт ещё не означает, что деньги пришли.

## Сначала проверьте в песочнице

Начинайте с тестового ключа `sk_test_…`. Он работает только с песочницей: настоящий
Kaspi не участвует, деньги не двигаются. Песочные инструменты (`sandbox_pay`,
`sandbox_expire`, `sandbox_reject`, `sandbox_bill_now`) позволяют довести счёт до оплаты,
просрочки или отказа и проверить весь сценарий. Боевой ключ `sk_live_…` ставьте, только
когда всё работает.

## Установка

Нужен Node.js 18 или новее. Ключ создаётся в кабинете Aitole.

### Claude Desktop

`claude_desktop_config.json` (Settings → Developer → Edit Config):

```json
{
  "mcpServers": {
    "aitole": {
      "command": "npx",
      "args": ["-y", "aitole-mcp"],
      "env": {
        "AITOLE_API_KEY": "sk_test_..."
      }
    }
  }
}
```

### Claude Code

```bash
claude mcp add aitole --env AITOLE_API_KEY=sk_test_... -- npx -y aitole-mcp
```

### Cursor

`~/.cursor/mcp.json` (или `.cursor/mcp.json` в проекте):

```json
{
  "mcpServers": {
    "aitole": {
      "command": "npx",
      "args": ["-y", "aitole-mcp"],
      "env": {
        "AITOLE_API_KEY": "sk_test_..."
      }
    }
  }
}
```

### Из исходников

```bash
git clone https://github.com/aitole-kz/aitole-mcp.git
cd aitole-mcp && npm install && npm test
```

В конфиге клиента вместо `npx -y aitole-mcp` укажите `node /полный/путь/aitole-mcp/src/index.js`.

## Переменные окружения

| переменная | обязательна | что это |
|---|---|---|
| `AITOLE_API_KEY` | да | ключ `sk_test_…` (песочница) или `sk_live_…` (боевой) |
| `AITOLE_BASE_URL` | нет | адрес API, по умолчанию `https://api.aitole.kz`; только `https://`, `http://` — лишь для localhost |

Формат ключа проверяется при запуске: при ошибке сервер завершится с понятным
сообщением. Ключ никогда не пишется в логи и не возвращается в ответах инструментов.

## Инструменты

Всего 24 инструмента — те же, что у удалённого сервера `https://api.aitole.kz/mcp`.

| инструмент | что делает |
|---|---|
| `account_status` | с чего начать: песочница или боевой ключ, тариф и расход, подключена ли касса Kaspi |
| `create_qr` | QR Kaspi на сумму; ссылка `qr_token` живёт около 5 минут |
| `create_invoice` | счёт на номер телефона, клиент оплачивает в приложении Kaspi |
| `get_operation` | операция по id и её статус |
| `list_operations` | список операций с фильтрами по статусу, типу и датам |
| `cancel_operation` | **необратимо:** отменить неоплаченный QR или счёт |
| `refund` | **двигает деньги, необратимо:** полный или частичный возврат |
| `create_payment_link` | постоянная ссылка `aitole.kz/pay/<адрес>` |
| `list_payment_links` | ссылки со статистикой `paid_count` / `paid_total` |
| `get_payment_link` | одна ссылка по id со статистикой |
| `update_payment_link` | изменить ссылку или отключить её (`status: "disabled"`) и включить обратно |
| `create_subscription` | регулярный счёт: счёт уходит клиенту по расписанию |
| `list_subscriptions` | список регулярных счетов |
| `get_subscription` | один регулярный счёт по id: статус, расписание, `next_billing_at` |
| `list_subscription_invoices` | счета, которые выставил регулярный счёт, и их статусы |
| `update_subscription` | изменить сумму будущих счетов, описание, время, имя или `metadata` |
| `pause_subscription` | поставить на паузу: новые счета не уходят до возобновления |
| `resume_subscription` | возобновить с ближайшей даты по расписанию |
| `cancel_subscription` | **необратимо:** отменить регулярный счёт |
| `list_events` | журнал событий (`payment.paid` и другие) |
| `sandbox_pay` | песочница: клиент оплатил |
| `sandbox_expire` | песочница: счёт просрочен |
| `sandbox_reject` | песочница: клиент отклонил счёт |
| `sandbox_bill_now` | песочница: следующий шаг регулярного счёта сейчас |

Как сервер ведёт себя с деньгами:

- `Idempotency-Key` для `create_qr`, `create_invoice`, `create_subscription`, `refund`,
  `cancel_operation`, `cancel_subscription`, `pause_subscription` и `resume_subscription`
  ставится сам. Передайте `idempotency_key`
  (например, номер заказа `order-1024`), и повтор вернёт тот же результат, а не второй
  счёт. Сервер добавляет к нему префикс инструмента (`mcp-qr-order-1024`), чтобы один
  номер заказа в разных инструментах не конфликтовал. Без `idempotency_key` ключ
  случайный, и повтор создаст дубль. `create_payment_link` на стороне API не идемпотентен.
- `update_payment_link` и `update_subscription` меняют только переданные поля; вызов без
  полей для изменения отклоняется до запроса к API.
- Описания `refund` и `cancel_*` прямо говорят, что действие необратимо, поэтому клиент
  спрашивает подтверждение у пользователя.
- С ключом `sk_live_…` ответы инструментов, связанных с деньгами, несут пометку о
  живом режиме.
- Песочные инструменты с боевым ключом ничего не отправляют и отвечают отказом.
- Kaspi может отказать с HTTP 200 и `status: "failed"`; сервер помечает такой ответ
  как отказ, а не успех.
- Куда уходят вебхуки о платежах, меняет только владелец в кабинете: инструментов для
  вебхуков нет намеренно.
- Ошибки API приходят текстом с `code`, `category`, `request_id` и подсказкой, можно ли
  повторять.

## Документация

- Справочник API: https://aitole.kz/docs/
- Примеры интеграции (Node.js, Python, PHP, curl): https://github.com/aitole-kz/aitole-examples

## Важно

Aitole — независимый сервис. Не банк, не платёжная организация и не партнёр
АО «Kaspi Bank», с Kaspi Bank не аффилирован; Kaspi и Kaspi Pay — товарные знаки их
владельцев. Деньги покупателей идут напрямую на Kaspi-счёт мерчанта, Aitole их не хранит.

## English

`aitole-mcp` is a Model Context Protocol server for the [Aitole API](https://aitole.kz/docs/),
a REST API over a merchant's Kaspi Pay account in Kazakhstan. It gives MCP clients
(Claude Desktop, Claude Code, Cursor and others) tools to create Kaspi QR payments,
invoices to a phone number, permanent payment links and recurring invoices (view, update,
disable, pause and resume them), check account and operation status, read the event log
and issue refunds. It has the same 24 tools as the remote server `https://api.aitole.kz/mcp`.

- Amounts are integer tenge (KZT); phones are E.164. A payment is confirmed only by the
  operation status `paid`.
- Test in the sandbox first with a `sk_test_…` key: no real money moves. Switch to
  `sk_live_…` only when everything works.
- Start with `account_status`: it shows sandbox or live, the plan and usage, and whether a
  Kaspi cashier is connected.
- Configure with `AITOLE_API_KEY` (required) and `AITOLE_BASE_URL` (optional, defaults to
  `https://api.aitole.kz`). Run with `npx -y aitole-mcp`; config snippets are above.
- `Idempotency-Key` is generated automatically; pass `idempotency_key` to make retries safe.
  `refund` and `cancel_*` are marked irreversible so the client asks the user first.
  Sandbox tools refuse to run with a live key.

Aitole is an independent service, not a bank, and is not affiliated with Kaspi Bank.
Examples: https://github.com/aitole-kz/aitole-examples

## Лицензия

MIT, см. [LICENSE](LICENSE).
