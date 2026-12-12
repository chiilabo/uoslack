const labels = document.documentElement.lang === "ja"
  ? { copy: "コピー", copied: "コピー済み", selected: "選択済み・手動でコピー" }
  : { copy: "Copy", copied: "Copied", selected: "Selected. Copy manually." };

for (const code of document.querySelectorAll(".init-example > code")) {
  const pre = code.parentElement;
  const wrapper = document.createElement("div");
  wrapper.className = "copy-block";
  pre.replaceWith(wrapper);

  const button = document.createElement("button");
  button.type = "button";
  button.className = "copy-button";
  button.textContent = labels.copy;

  const status = document.createElement("span");
  status.className = "copy-status";
  status.setAttribute("role", "status");
  wrapper.append(button, pre, status);

  let resetTimer;
  button.addEventListener("click", async () => {
    clearTimeout(resetTimer);
    status.textContent = "";

    try {
      await navigator.clipboard.writeText(code.textContent);
      button.textContent = status.textContent = labels.copied;
      resetTimer = setTimeout(() => {
        button.textContent = labels.copy;
        status.textContent = "";
      }, 2000);
    } catch {
      const range = document.createRange();
      range.selectNodeContents(code);
      window.getSelection().removeAllRanges();
      window.getSelection().addRange(range);
      button.textContent = status.textContent = labels.selected;
    }
  });
}
