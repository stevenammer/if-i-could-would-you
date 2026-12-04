const button = document.getElementById("copy");
const status = document.getElementById("copy-status");

if (navigator.clipboard?.writeText) {
  button.hidden = false;
  button.addEventListener("click", async () => {
    try {
      const response = await fetch("audit-your-ai-setup.txt");
      if (!response.ok) throw new Error("Prompt unavailable");
      await navigator.clipboard.writeText(await response.text());
      status.textContent = "Prompt copied.";
    } catch {
      status.textContent = "The prompt couldn’t be copied. Use the plain-text download.";
    }
  });
}
