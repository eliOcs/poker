/** @param {Element} element - A rendered game creation form */
export async function selectHeadsUp(element) {
  const select = [...element.querySelectorAll("select")].find((candidate) =>
    [...candidate.options].some((option) => option.text.trim() === "Heads-Up"),
  );
  select.value = "2";
  select.dispatchEvent(new Event("change"));
  await element.updateComplete;
}
