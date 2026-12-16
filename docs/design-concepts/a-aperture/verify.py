"""Optional smoke checks for the standalone Aperture mock-up, never for real capture.
Run with Python 3.10+, Playwright Chromium installed. No server or project deps.
"""
from argparse import ArgumentParser
from base64 import b64decode
from hashlib import sha256
from pathlib import Path
from shutil import which
from subprocess import check_output
from tempfile import TemporaryDirectory
from time import monotonic

from playwright.sync_api import sync_playwright


def digest(blob):
    return sha256(blob).hexdigest()


def check(browser, folder):
    url = Path(__file__).with_name("index.html").as_uri()
    errors, requests = [], []
    page = browser.new_page(viewport={"width": 1440, "height": 900},
                            locale="zh-CN", accept_downloads=True)
    page.set_default_timeout(8000)
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("console", lambda msg: errors.append(msg.text) if msg.type == "error" else None)
    page.on("request", lambda r: requests.append(r.url) if r.url.startswith(("http:", "https:")) else None)
    page.goto(url + "?clean=1#2")
    ev, keys, mouse = page.evaluate, page.keyboard, page.mouse

    def until(condition):
        deadline = monotonic() + 5
        while not ev(condition):
            if monotonic() >= deadline:
                raise AssertionError(condition)
            page.wait_for_timeout(25)

    def click(name):
        page.locator(f'[data-act="{name}"]').first.click()

    def download(action="download"):
        with page.expect_download(timeout=22000) as event:
            click(action)
        received = event.value
        path = folder / Path(received.suggested_filename).name
        received.save_as(path)
        assert path.stat().st_size
        return path

    def frame():
        url = ev("document.getElementById('preview').toDataURL()")
        return digest(b64decode(url.split(",")[1]))

    def drag(pixels, fine=False):
        field = page.locator("#size").bounding_box()
        x = field["x"] + 6 + (field["width"] - 12) * (ev("committed.size") - 16) / 68
        y = field["y"] + field["height"] / 2
        mouse.move(x, y)
        if fine:
            keys.down("Shift")
        mouse.down()
        mouse.move(x + pixels, y, steps=8)
        if fine:
            keys.up("Shift")

    click("source:1")
    click("pick:1")
    keys.press("Escape")
    assert ev("selectedWindow===0 && screenId===2")
    click("source:1")
    click("pick:1")
    click("confirmWindow")
    assert ev("selectedWindow===1 && screenId===2")
    click("fps:2")
    click("device:0")
    click("input:0")
    click("device:2")
    keys.press("Escape")
    assert ev("devices[0]===0 && devices[2]===-1 && screenId===2 && fps===2")
    click("record")
    keys.press("m")
    click("pause")
    assert ev("seqMarks.length===1 && paused")
    click("pause")
    click("stop")
    assert ev("seqMarks.length===1 && screenId===6 && !playing")
    assert ev("zoomAt(4.6,committed)===zoomAt(5.8,committed) && zoomAt(7.55,committed)===1")
    click("seek:2.75")
    click("split")
    assert ev("pos===2.75 && committed.cuts.length===1")
    click("undo")
    click("toggleScene")
    click("rail:pointer")
    assert ev("screenId===7 && selectedWindow===0 && pos===2.75 && !committed.cuts.length")
    before = frame()
    click("play")
    start = ev("pos")
    drag(83)
    print("Playing drag: committed, draft, undo count", ev("[committed.size,draft.size,hist.length]"))
    assert ev("draft.size>55 && committed.size===42 && hist.length===0 && playing")
    assert ev("pos") > start
    mouse.up()
    click("play")
    assert ev("hist.length===1 && committed.size>55")
    keys.press("Control+z")
    click("seek:2.75")
    assert ev("committed.size===42 && hist.length===0") and frame() == before
    drag(83, fine=True)
    print("Fine drag:", ev("draft.size"))
    assert ev("draft.size>42 && draft.size<49")
    keys.press("Escape")
    mouse.up()
    assert ev("!draft && committed.size===42 && hist.length===0") and frame() == before
    drag(64)
    assert frame() != before
    mouse.up()
    assert ev("hist.length===1")
    keys.press("Control+z")
    keys.press("Control+Shift+z")
    assert ev("committed.size>42")
    page.locator("#size").click(button="right")
    assert ev("committed.size===42")
    page.locator("#size").dblclick()
    page.locator("#manual").fill("63")
    keys.press("Enter")
    until("committed.size===63")
    click("skin:3")
    click("color:2")
    styled = frame()
    settings = download("save")
    click("reset")
    assert ev("committed.size===42")
    with page.expect_file_chooser() as picker:
        click("open")
    picker.value.set_files(settings)
    until("committed.size===63 && committed.skin===3 && committed.fill===2")
    assert frame() == styled
    click("go:8")
    click("format:1")
    still = download()
    assert digest(still.read_bytes()) == styled
    print("PNG, preview and reopened project: identical PNG digest", styled[:16])
    click("format:0")
    click("download")
    page.wait_for_timeout(250)
    click("abort")
    until("!exporting")
    assert "取消" in page.locator("#status").text_content()
    movie = download()
    assert movie.read_bytes()[:4] == b"\x1aE\xdf\xa3"
    if which("ffprobe"):
        report = check_output(["ffprobe", "-v", "error", "-count_frames", "-select_streams", "v:0",
                               "-show_entries", "stream=codec_name,width,height,nb_read_frames",
                               "-of", "csv=p=0", str(movie)], text=True).strip()
        print("Decoded WebM:", report)
        codec, width, height, count = report.split(",")
        assert (codec, width, height) == ("vp8", "1280", "720") and int(count) > 0
    assert ev("!document.querySelector('#tabs button:disabled') && !$('#accept').disabled")
    keys.press("?")
    page.locator("#accept").click()
    page.set_viewport_size({"width": 960, "height": 680})
    for num in range(1, 9):
        keys.press(str(num))
        until(f"screenId==={num}")
        assert ev("document.documentElement.scrollWidth===innerWidth && document.documentElement.scrollHeight===innerHeight")
        if num == 4:
            assert page.locator(".deviceMenu").bounding_box()["y"] >= 0
        if num >= 6:
            assert page.locator("#preview").is_visible() and page.locator("#play").is_visible()
        if num == 7:
            drag(40)
            mouse.up()
            keys.press("Control+z")
            assert ev("committed.size===63")
    assert not errors, errors
    assert not requests, requests
    page.close()

    high = browser.new_page(viewport={"width": 960, "height": 680}, device_scale_factor=1.5,
                            reduced_motion="reduce")
    high.goto(url + "#4")
    assert high.evaluate("devicePixelRatio===1.5 && matchMedia('(prefers-reduced-motion: reduce)').matches")
    box = high.locator(".deviceMenu").bounding_box()
    assert box["y"] >= 0 and box["x"] >= 0
    assert box["x"] + box["width"] <= 960 and box["y"] + box["height"] <= 680
    high.close()
    print("PASS · Synthetic only · 1440×900, 960×680; DPR 1.5 reduced-motion menu")


if __name__ == "__main__":
    parser = ArgumentParser()
    parser.add_argument("--chromium", help="Path to an existing Chromium; defaults to Playwright Chromium")
    args = parser.parse_args()
    with sync_playwright() as kit, TemporaryDirectory() as temp:
        browser = kit.chromium.launch(headless=True, executable_path=args.chromium)
        print("Chromium", browser.version)
        try:
            check(browser, Path(temp))
        finally:
            browser.close()
