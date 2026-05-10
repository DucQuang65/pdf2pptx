import os
import sys
from copy import deepcopy
from pptx import Presentation

import re

def _sorted_parts(output_dir):
    files = [f for f in os.listdir(output_dir) if f.startswith("part-") and f.endswith(".pptx")]
    def key_fn(name):
        # Handles part-01-05.pptx, part-0001.pptx, part-1-1.pptx
        match = re.search(r"part-(\d+)", name)
        if match:
            return int(match.group(1))
        return 0
    return [os.path.join(output_dir, f) for f in sorted(files, key=key_fn)]

def _clone_slide(prs_master, slide):
    layout = prs_master.slide_layouts[0]
    new_slide = prs_master.slides.add_slide(layout)
    # Remove default placeholders
    for shape in list(new_slide.shapes):
        try:
            new_slide.shapes._spTree.remove(shape.element)
        except Exception:
            pass
    for shape in slide.shapes:
        try:
            new_slide.shapes._spTree.insert_element_before(deepcopy(shape.element), "p:extLst")
        except Exception:
            # If a shape can't be deep-copied into the new slide, skip it
            continue

def merge_pptx(input_files, output_file):
    if not input_files:
        print("No PPTX parts found to merge.")
        return 1

    print("Merging PPTX parts (best-effort). Complex layouts may not be perfect.")
    prs_master = Presentation(input_files[0])
    for part in input_files[1:]:
        prs_to_add = Presentation(part)
        for slide in prs_to_add.slides:
            _clone_slide(prs_master, slide)

    prs_master.save(output_file)
    print(f"Merged into {output_file}")
    return 0

if __name__ == "__main__":
    output_dir = sys.argv[1] if len(sys.argv) > 1 else "."
    parts = _sorted_parts(output_dir)
    output_file = os.path.join(output_dir, "final_presentation.pptx")
    raise SystemExit(merge_pptx(parts, output_file))
