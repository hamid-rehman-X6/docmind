# Try DocMind chat with curl

Start Docker, run migrations, and configure `.env` following the [local setup guide](setup.md). Use a user who already has a workspace and an indexed document. For this example upload a TXT file containing `The onboarding handbook contains the access checklist.`.

## Choose a provider

- **Fake.** Set `CHAT_PROVIDER=fake` and `EMBEDDING_PROVIDER=fake` in the repository root `.env`. Start the API and worker with `pnpm dev`. The fake provider quotes retrieved text, and both providers run locally.
- **OpenAI.** Set `CHAT_PROVIDER=openai`, `CHAT_MODEL=gpt-4o-mini` (example), `EMBEDDING_PROVIDER=openai`, and your `OPENAI_API_KEY` in the ignored root `.env`. Set the input and output price settings for your model. Restart both the API and worker and upload the example document in a fresh workspace to index it with the OpenAI embedding model. Text from the question and retrieved sources is sent to the provider. The same curl commands work for either provider.

## Stream an answer

Run these PowerShell commands. The access token is captured in a variable. The login endpoint expects the origin only when supplied.

```powershell
$api = 'http://127.0.0.1:3001'
$email = Read-Host 'DocMind account email'
$credential = Get-Credential -UserName $email -Message 'DocMind login password'
$login = @{ email = $email; password = $credential.GetNetworkCredential().Password } | ConvertTo-Json -Compress
$session = $login | curl.exe -fsS -H 'Content-Type: application/json' --data-binary '@-' "$api/auth/login" | ConvertFrom-Json
$auth = "Authorization: Bearer $($session.accessToken)"
$account = curl.exe -fsS -H $auth "$api/auth/me" | ConvertFrom-Json
$account.workspaces | Select-Object id, name
$workspace = Read-Host 'Workspace ID containing the indexed handbook'
$path = "$api/workspaces/$workspace/conversations"
$chat = '{"title":"SSE check"}' | curl.exe -fsS -H $auth -H 'Content-Type: application/json' --data-binary '@-' $path | ConvertFrom-Json
'{"content":"onboarding handbook"}' | curl.exe -N --fail-with-body -H $auth -H 'Content-Type: application/json' --data-binary '@-' "$path/$($chat.id)/messages"
```

Expect a `start` frame, at least one `token` frame, `citations`, and `done`. Copy `messageId` from `start` or `done` to regenerate the last answer.

```powershell
$message = Read-Host 'Latest assistant message ID'
curl.exe -N --fail-with-body -H $auth -X POST "$path/$($chat.id)/messages/$message/regenerate"
curl.exe -fsS -H $auth "$path/$($chat.id)"
```

To test stopping on the fake provider, send `{"content":"onboarding handbook [simulate slow]"}`, then press Ctrl+C after the first token. Fetch the conversation and look for `status: stopped`. Add `[simulate error]` to test a mid-stream error. The fake search path drops these control markers before retrieval. If the library has no relevant text, you will receive a normal answer explaining that no relevant source was found.
