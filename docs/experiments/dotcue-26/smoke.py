"""Browser smoke against the self-contained (synthetic) demo. Never starts app capture."""
import argparse
from pathlib import Path

from playwright.sync_api import sync_playwright

parser = argparse.ArgumentParser()
parser.add_argument('--browser', help='Path to Chromium, otherwise use Playwright installation')
parser.add_argument('--screenshot', help='Optional 1440×900 PNG output')
args = parser.parse_args()
root = Path(__file__).resolve().parent
url = (root / 'demo.html').as_uri()

with sync_playwright() as runtime:
    browser = runtime.chromium.launch(executable_path=args.browser, headless=True, args=['--disable-dev-shm-usage'])
    for size in ({'width': 960, 'height': 600}, {'width': 1440, 'height': 900}):
        page = browser.new_page(viewport=size, locale='zh-CN')
        errors, external = [], []
        page.on('pageerror', lambda exc: errors.append(str(exc)))
        page.on('request', lambda req: external.append(req.url) if req.url.startswith(('http:', 'https:')) else None)
        page.goto(url + '?smoke=1')
        assert page.locator('body').get_attribute('data-smoke') == 'pass', errors
        assert page.evaluate('document.documentElement.scrollWidth === innerWidth')
        page.locator('#task').select_option('second')
        page.get_by_role('button', name='打开对应画面落点').click()
        assert page.locator('#map-actions button').count() == 3
        page.locator('#map-actions [data-id=option-2]').click()
        assert '1.765' in page.locator('#jump').inner_text()
        page.get_by_role('button', name='撤销定位').click()
        assert '4.550' in page.locator('#clock').inner_text()
        page.locator('#task').select_option('scroll')
        assert page.locator('#map-actions button').count() == 0
        assert '不显示旧落点' in page.locator('#result').inner_text()
        assert not errors and not external, (errors, external)
        print(browser.version, f'{size["width"]}×{size["height"]}: interaction passed; external requests=0')
        if args.screenshot and size['width'] == 1440:
            page.locator('#task').select_option('second')
            page.get_by_role('button', name='打开对应画面落点').click()
            page.screenshot(path=args.screenshot.replace('.png', '-map.png'))
            page.locator('#task').select_option('peer')
            page.evaluate('goto(8.98)')
            page.screenshot(path=args.screenshot)
        page.close()
    browser.close()
