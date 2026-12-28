/** Display initialization errors even if the game module never finishes loading. */
export function startupError(message: string): void {
  const menu = document.getElementById('menu');
  if (menu) { menu.hidden = false; menu.removeAttribute('inert'); }
  const article = menu?.querySelector('article');
  if (!article) return;
  const box = document.createElement('div');
  box.setAttribute('role', 'alert');
  const text = document.createElement('p');
  text.textContent = message;
  const reload = document.createElement('button');
  reload.textContent = 'Повторить запуск';
  reload.onclick = () => location.reload();
  box.append(text, reload);
  article.replaceChildren(box);
}

void import('./game').catch((error: unknown) => {
  console.error(error);
  const detail = error instanceof Error ? error.message : String(error);
  startupError(/WebGL2/i.test(detail)
    ? 'Не удалось включить WebGL2. Проверь аппаратное ускорение или открой игру в другом браузере. Сохранения не изменены.'
    : `Не удалось запустить игру. ${detail}`);
});
