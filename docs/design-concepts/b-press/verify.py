"""Optional test for the standalone concept. No recording, devices, or installation.
Requires Playwright and a Chromium build with WebM support, plus ffprobe on PATH.
Use PRESS_CHROMIUM for a non-default executable. Writes only temporary files.
"""
from playwright.sync_api import sync_playwright
from pathlib import Path
import json, os, tempfile
import subprocess
base = Path(__file__).resolve().with_name('index.html').as_uri()
with tempfile.TemporaryDirectory(prefix='focuscast-press-') as tmp, sync_playwright() as ctrl:
    out = Path(tmp)
    b = ctrl.chromium.launch(executable_path=os.environ.get('PRESS_CHROMIUM'), headless=True)
    p = b.new_page(viewport=dict(width=1440, height=900), device_scale_factor=1, locale='zh-CN', accept_downloads=True)
    errors = []
    req = []
    p.on('pageerror', lambda e: errors.append(str(e)))
    p.on('request', lambda r: req.append(r.url[:100]) if r.url.startswith(('http:', 'https:')) else None)
    p.set_default_timeout(3500)
    p.goto(base)
    p.wait_for_timeout(220)
    print('Chromium', b.version, errors)
    assert p.locator('#dock').is_visible()
    p.locator('[data-src=window]').click()
    p.locator('[data-window="1"]').click()
    assert 'tide.ts' in p.locator('#dockLabel').inner_text()
    p.locator('[data-device=mic]').click()
    p.locator('#pop .switch').click()
    assert p.locator('#pop .switch').get_attribute('aria-pressed') == 'true'
    p.keyboard.press('Escape')
    assert p.evaluate('document.activeElement.dataset.device') == 'mic'
    p.locator('.recKey').click()
    p.locator('[data-action=pause]').click()
    assert '暂停' in p.locator('#onair').inner_text()
    p.locator('[data-action=stamp]').click()
    p.locator('#onair [data-go=studio]').click()
    assert p.locator('#work').is_visible()
    p.locator('#play').click()
    p.wait_for_timeout(400)
    p.locator('#play').click()
    p.locator('#ruler button').first.click()
    assert p.locator('#now').inner_text() == '00:01.15'
    p.locator('#split').click()
    p.locator('#undo').click()
    assert p.locator('.cut').count() == 0
    p.locator('[data-tool=pointer]').click()
    data = lambda: p.evaluate('()=>[model.size, current().size,undo.length,redo.length]')
    before = data()
    assert before[0] == 50
    slider = p.locator('[data-slider=size]')
    loc = slider.bounding_box()
    x = loc['x'] + 90
    y = loc['y'] + 11
    sample = lambda: p.evaluate("()=> $('screen').toDataURL()")
    initial = sample()
    p.mouse.move(x, y)
    p.mouse.down()
    p.mouse.move(x + 70, y, steps=25)
    assert data()[0] == 50 and data()[1] > 50 and (sample() != initial) and (data()[2] == before[2])
    p.mouse.up()
    after = data()
    print('gesture', before, after)
    assert after[0] > 50 and after[2] == before[2] + 1
    p.keyboard.press('Control+z')
    assert data()[0] == 50 and sample() == initial
    p.keyboard.press('Control+y')
    assert data()[0] == after[0]
    p.mouse.move(x, y)
    p.mouse.down()
    p.mouse.move(x + 50, y, steps=8)
    p.keyboard.press('Escape')
    p.mouse.up()
    assert data() == after
    p.keyboard.down('Shift')
    p.mouse.move(x, y)
    p.mouse.down()
    p.mouse.move(x + 70, y, steps=7)
    p.mouse.up()
    p.keyboard.up('Shift')
    assert 0 < data()[0] - after[0] < 7
    slider.click(button='right')
    assert data()[0] == 50
    slider.dblclick()
    n = p.locator('input[data-number=size]')
    n.fill('87')
    n.press('Enter')
    assert data()[0] == 87
    p.locator('[data-skin=ring]').click()
    with p.expect_download() as d:
        p.locator('#saveBtn').click()
    d.value.save_as(out / 'test.json')
    p.locator('[data-skin=dot]').click()
    p.locator('#file').set_input_files(out / 'test.json')
    p.wait_for_timeout(160)
    assert p.evaluate('model.skin') == 'ring' and data()[0] == 87
    p.locator('#topEdit [data-go=export]').click()
    assert p.evaluate("()=> $('outCanvas').toDataURL()===$('screen').toDataURL()")
    p.locator('[data-format=png]').click()
    with p.expect_download() as d:
        p.locator('#exportNow').click()
    d.value.save_as(out / 'frame.png')
    p.locator('[data-format=webm]').click()
    print('codec', p.evaluate("typeof MediaRecorder+':'+MediaRecorder.isTypeSupported('video/webm;codecs=vp8')"))
    p.locator('#exportNow').click()
    p.wait_for_timeout(360)
    print('state', p.locator('#exportStatus').inner_text())
    p.locator('#cancelExport').click()
    p.wait_for_timeout(250)
    assert '已取消' in p.locator('#exportStatus').inner_text()
    with p.expect_download(timeout=16000) as d:
        p.locator('#exportNow').click()
    d.value.save_as(out / 'clip.webm')
    p.locator('#close').click()
    for width, height in [(960, 720), (1440, 900)]:
        p.set_viewport_size(dict(width=width, height=height))
        p.wait_for_timeout(160)
        assert p.evaluate("document.body.scrollWidth<=innerWidth && $('screen').clientWidth>450 && $('play').getBoundingClientRect().bottom<innerHeight")
        p.locator('#scene').click()
        p.locator('#topEdit [data-go=export]').click()
        p.keyboard.press('Escape')
        assert p.locator('#work').is_visible()
    assert not req and (not errors), (req, errors)
    print('UI pass; page errors', errors, 'HTTP(S)', req)
    meta = json.loads(subprocess.check_output(['ffprobe', '-v', 'error', '-show_entries', 'stream=codec_name,width,height,nb_read_frames', '-count_frames', '-of', 'json', out / 'clip.webm']))['streams'][0]
    print('Video:', meta)
    assert (meta['width'], meta['height']) == (1280, 720) and int(meta['nb_read_frames']) > 1
    b.close()
