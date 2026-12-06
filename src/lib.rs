use bookworm_core::{
    book::Book,
    font::{Face, FontSet},
    layout::Geometry,
    model::Position,
    render,
};
use std::{cell::RefCell, collections::HashMap};
use wasm_bindgen::prelude::*;

macro_rules! font {
    ($file:literal) => {
        include_bytes!(concat!("../../bookworm-engine/fonts/", $file))
    };
}

const MONO: &[u8] = font!("LiberationMono-Regular.ttf");

fn bundled(family: &str) -> [&'static [u8]; 4] {
    match family {
        "PT Sans" => [
            font!("PTSans-Regular.ttf"), font!("PTSans-Italic.ttf"),
            font!("PTSans-Bold.ttf"), font!("PTSans-BoldItalic.ttf"),
        ],
        "Charis SIL" => [
            font!("CharisSIL-Regular.ttf"), font!("CharisSIL-Italic.ttf"),
            font!("CharisSIL-Bold.ttf"), font!("CharisSIL-BoldItalic.ttf"),
        ],
        "Literata" => [
            font!("Literata.ttf"), font!("Literata-Italic.ttf"),
            font!("Literata.ttf"), font!("Literata-Italic.ttf"),
        ],
        _ => [
            font!("PTSerif-Regular.ttf"), font!("PTSerif-Italic.ttf"),
            font!("PTSerif-Bold.ttf"), font!("PTSerif-BoldItalic.ttf"),
        ],
    }
}

thread_local! {
    static FACES: RefCell<HashMap<String, Vec<Face>>> = RefCell::new(HashMap::new());
}

fn fonts(family: &str, custom: Vec<Uint8Array>) -> Result<FontSet, String> {
    FACES.with(|cache| {
        let mut cache = cache.borrow_mut();
        if !cache.contains_key(family) {
            let data = if custom.len() == 4 {
                custom.into_iter().map(|bytes| bytes.to_vec()).collect::<Vec<_>>()
            } else {
                bundled(family).iter().map(|bytes| bytes.to_vec()).collect()
            };
            let mut faces = data.into_iter().chain([MONO.to_vec()])
                .map(Face::from_bytes).collect::<Result<Vec<_>, _>>()?;
            if family == "Literata" {
                let tag = bookworm_core::font::ttf_parser::Tag::from_bytes(b"wght");
                for face in &mut faces[2..4] {
                    face.ttf.set_variation(tag, 700.0);
                    face.rb.set_variations(&[rustybuzz::Variation { tag, value: 700.0 }]);
                }
            }
            cache.insert(family.to_owned(), faces);
        }
        let faces = cache[family].iter().map(|face| Face {
            rb: face.rb.clone(),
            ttf: face.ttf.clone(),
            upem: face.upem,
            ascender: face.ascender,
            descender: face.descender,
            x_height: face.x_height,
        }).collect();
        Ok(FontSet::new(faces))
    })
}

use js_sys::Uint8Array;

fn theme(colors: &[u32]) -> render::Theme {
    fn rgb(color: u32) -> [u8; 3] {
        let [_, red, green, blue] = color.to_be_bytes();
        [red, green, blue]
    }

    match colors {
        [bg, fg, secondary, panel, accent] => render::Theme {
            bg: rgb(*bg),
            fg: rgb(*fg),
            secondary: rgb(*secondary),
            panel: rgb(*panel),
            accent: rgb(*accent),
        },
        _ => render::DAY,
    }
}

#[wasm_bindgen]
pub struct Reader {
    book: Book,
}

#[wasm_bindgen]
impl Reader {
    #[wasm_bindgen(constructor)]
    pub fn new(
        bytes: &[u8],
        width: u32,
        height: u32,
        font_size: f32,
        family: &str,
        custom: Vec<Uint8Array>,
        bionic: bool,
        scroll: bool,
        vertical_margin: f32,
        horizontal_margin: f32,
        line_spacing: f32,
    ) -> Result<Reader, String> {
        let fonts = fonts(family, custom)?;
        let width = width.clamp(120, 2400) as f32;
        let height = height.clamp(260, 3200) as f32;
        let step = font_size.clamp(14.0, 100.0) * 1080.0 / width;
        let mut geometry = Geometry::new(width, height, step, fonts.faces[0].x_height, scroll);
        geometry.margin_x = horizontal_margin.max(font_size * 0.35).min(width * 0.22);
        geometry.margin_y = vertical_margin.clamp(font_size * 0.5, height * 0.2);
        geometry.leading = line_spacing * font_size / geometry.font_size;
        geometry.bionic = bionic;
        let book = Book::open(bytes, fonts, geometry)?;
        if book.page_count() == 0 {
            return Err("В книге нет страниц для чтения.".into());
        }
        Ok(Self { book })
    }

    pub fn title(&self) -> String { self.book.doc.title.clone() }
    pub fn author(&self) -> String { self.book.doc.authors.join(", ") }
    pub fn page_count(&self) -> usize { self.book.page_count() }

    pub fn first_page_at(&self, block: u32, offset: u32) -> usize {
        self.book.page_of(Position { block, offset })
    }

    pub fn position(&self, page: usize, top: f32) -> Vec<u32> {
        let position = if self.book.g.scroll {
            self.book.pos_at(page, top)
        } else {
            self.book.page(page).map(|p| p.start).unwrap_or_default()
        };
        vec![position.block, position.offset]
    }

    pub fn position_at_text(&self, mut offset: usize) -> Vec<u32> {
        for (index, block) in self.book.doc.blocks.iter().enumerate() {
            let text = block.text();
            let mut utf16 = 0;
            let mut chars = 0;
            for character in text.chars() {
                if utf16 >= offset {
                    return vec![index as u32, chars];
                }
                utf16 += character.len_utf16();
                chars += 1;
            }
            if offset <= utf16 { return vec![index as u32, chars]; }
            offset = offset.saturating_sub(utf16 + 2);
        }
        vec![0, 0]
    }

    pub fn top(&self, page: usize, block: u32, offset: u32) -> f32 {
        self.book.top_of(page, Position { block, offset })
    }

    pub fn heights(&self) -> Vec<f32> {
        (0..self.book.page_count()).filter_map(|n| self.book.page(n).map(|page| page.height)).collect()
    }

    pub fn toc(&self) -> String {
        self.book.toc().into_iter()
            .map(|(level, page, title)| format!("{level}\t{page}\t{}", title.replace(['\n', '\r', '\t'], " ")))
            .collect::<Vec<_>>().join("\n")
    }

    pub fn footer(&self, page: usize, top: f32) -> String {
        let (time, _) = if self.book.g.scroll {
            self.book.scroll_footer(page, top)
        } else {
            self.book.footer(page)
        };
        time
    }

    pub fn note_at(&self, page: usize, x: f32, y: f32) -> String {
        self.book.hit(page, x, y).note.unwrap_or_default()
    }

    pub fn note_text(&self, id: &str) -> String {
        self.book.doc.notes.get(id).map(|blocks| blocks.iter()
            .map(|block| block.text()).collect::<Vec<_>>().join("\n\n"))
            .unwrap_or_default()
    }

    pub fn note_pixels(&self, id: &str, colors: &[u32]) -> Vec<u8> {
        let theme = theme(colors);
        render::note(&self.book, id, &theme).map(|pixmap| pixmap.take()).unwrap_or_default()
    }

    pub fn cells(&self, page: usize, top: f32, height: f32) -> String {
        self.book.selection_cells(page, top, height)
    }

    pub fn text(&self) -> String { self.book.selection_text() }

    pub fn report(&self, start: usize, end: usize) -> String {
        self.book.selection_report(start, end).unwrap_or_default()
    }

    pub fn pixels(&self, page: usize, top: f32, height: u32, colors: &[u32]) -> Vec<u8> {
        let theme = theme(colors);
        if self.book.g.scroll {
            return render::strip(&self.book, page, top, height, &theme).take();
        }
        let geometry = &self.book.g;
        let mut pixmap = render::canvas(geometry.width as u32, geometry.height as u32, &theme);
        if let Some(page) = self.book.page(page) {
            for line in &page.lines {
                render::draw_runs(&mut pixmap, &self.book.fonts, line.x, line.baseline, &line.runs, theme.fg);
            }
        }
        pixmap.take()
    }
}
