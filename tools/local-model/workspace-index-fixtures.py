"""Create the four originals used by the Windows workspace retrieval acceptance test."""

import sys
from pathlib import Path

from docx import Document
from PIL import Image, ImageDraw, ImageFont
from pptx import Presentation


def write_originals(directory: Path, water: int, volts: int, frequency: int, exposure: int):
    (directory / "garden.md").write_text(f"# 灌溉记录\n晨间浇花每盆使用 {water} 毫升水。", encoding="utf-8")
    word = Document()
    word.add_heading("声音实验", level=1)
    row = word.add_table(rows=1, cols=2).rows[0]
    row.cells[0].text = "音叉在实验中每秒振动的次数"
    row.cells[1].text = f"基频为 {frequency} 赫兹。"
    word.save(directory / "sound.docx")

    deck = Presentation()
    for title, body in [("观测前的准备", "检查望远镜和三脚架。"), ("天文摄影", f"拍摄星轨时将快门曝光时长设为 {exposure} 秒。")]:
        slide = deck.slides.add_slide(deck.slide_layouts[1])
        slide.shapes.title.text = title
        slide.placeholders[1].text = body
    deck.save(directory / "sky.pptx")

    image = Image.new("RGB", (1200, 400), "white")
    draw = ImageDraw.Draw(image)
    font = ImageFont.truetype("arial.ttf", 52)
    draw.text((72, 95), "Reserve battery test", fill="black", font=font)
    draw.text((72, 190), f"Nominal output: {volts} volts.", fill="black", font=font)
    image.save(directory / "battery.pdf", "PDF", resolution=150)


if __name__ == "__main__":
    write_originals(Path(sys.argv[1]), *(int(value) for value in sys.argv[2:]))
