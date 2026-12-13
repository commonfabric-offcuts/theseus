export const topicSettingsChoice = '.message-menu-list[aria-label="This topic"] button[role="menuitem"]:has([data-glyph="topic"])';

export async function openTopicSettings(press) {
  await press('#topic-menu');
  await press(topicSettingsChoice);
}

export async function pointTopicSettings(page, until, press = selector => page.point(selector)) {
  await openTopicSettings(async selector => {
    await until(() => page.evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)})?.getClientRects().length)`),
      `visible ${selector}`);
    await press(selector);
  });
}
