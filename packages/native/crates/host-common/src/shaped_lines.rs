use std::cell::RefCell;
use std::collections::hash_map::Entry as MapEntry;
use std::collections::{HashMap, VecDeque};
use std::rc::{Rc, Weak};
use std::thread::LocalKey;

pub const MAX_LINES: usize = 1024;
pub const MAX_TEXT_UNITS: usize = 64 * 1024;
const MAX_LINE_UNITS: usize = 4096;

type Styles<T> = [[HashMap<Rc<[u16]>, T>; 2]; 2];

/// Each immutable font owns its lines on the UI worker thread.
/// The worker shares a single lock-free FIFO budget across all fonts.
pub struct FontLines<T: 'static> {
    styles: Rc<RefCell<Styles<T>>>,
    budget: &'static LocalKey<RefCell<LineBudget<T>>>,
}

struct Entry<T> {
    styles: Weak<RefCell<Styles<T>>>,
    rtl: usize,
    kern: usize,
    text: Rc<[u16]>,
}

pub struct LineBudget<T> {
    entries: VecDeque<Entry<T>>,
    units: usize,
}

impl<T> LineBudget<T> {
    pub const fn new() -> Self {
        Self {
            entries: VecDeque::new(),
            units: 0,
        }
    }

    fn insert(&mut self, entry: Entry<T>) {
        self.units += entry.text.len();
        self.entries.push_back(entry);
        self.evict_to(MAX_LINES, MAX_TEXT_UNITS);
    }

    fn evict_to(&mut self, max_entries: usize, max_units: usize) -> usize {
        let mut evicted = 0;
        while self.entries.len() > max_entries || self.units > max_units {
            let Some(oldest) = self.entries.pop_front() else {
                break;
            };
            self.units = self.units.saturating_sub(oldest.text.len());
            if let Some(styles) = oldest.styles.upgrade()
                && styles.borrow_mut()[oldest.rtl][oldest.kern]
                    .remove(oldest.text.as_ref())
                    .is_some()
            {
                evicted += 1;
            }
        }
        evicted
    }

    pub fn clear(&mut self) -> usize {
        self.evict_to(0, 0)
    }

    pub fn shrink(&mut self, level: u32) -> usize {
        match level {
            0 => 0,
            1 => self.evict_to(MAX_LINES / 2, MAX_TEXT_UNITS / 2),
            _ => self.evict_to(MAX_LINES / 4, MAX_TEXT_UNITS / 4),
        }
    }
}

impl<T: Clone> FontLines<T> {
    pub fn new(budget: &'static LocalKey<RefCell<LineBudget<T>>>) -> Self {
        Self {
            styles: Rc::default(),
            budget,
        }
    }

    pub fn get_or_shape<E>(
        &self,
        text: &[u16],
        rtl: bool,
        kerning: bool,
        shape: impl FnOnce() -> Result<T, E>,
    ) -> Result<T, E> {
        if text.len() > MAX_LINE_UNITS {
            return shape();
        }
        let (rtl, kern) = (usize::from(rtl), usize::from(kerning));
        if let Some(line) = self.styles.borrow()[rtl][kern].get(text) {
            return Ok(line.clone());
        }
        let line = shape()?;
        let key: Rc<[u16]> = text.into();
        match self.styles.borrow_mut()[rtl][kern].entry(key.clone()) {
            MapEntry::Occupied(existing) => return Ok(existing.get().clone()),
            MapEntry::Vacant(slot) => slot.insert(line.clone()),
        };
        self.budget.with_borrow_mut(|budget| {
            budget.insert(Entry {
                styles: Rc::downgrade(&self.styles),
                rtl,
                kern,
                text: key,
            })
        });
        Ok(line)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    #[test]
    fn shares_only_successful_shapes_of_the_same_font_text_and_features() {
        thread_local! { static BUDGET: RefCell<LineBudget<usize>> = const { RefCell::new(LineBudget::new()) }; }
        let fonts = [FontLines::new(&BUDGET), FontLines::new(&BUDGET)];
        let texts: &[&[u16]] = &[&[], &[0], &[0xd800], &[0xfffd], &[0x65, 0x301], &[0xe9]];
        let mut expected = 0;
        for font in &fonts {
            for &text in texts {
                for rtl in [true, false] {
                    for kern in [true, false] {
                        assert_eq!(font.get_or_shape(text, rtl, kern, || Err(())), Err(()));
                        expected += 1;
                        assert_eq!(
                            font.get_or_shape(text, rtl, kern, || Ok::<_, ()>(expected)),
                            Ok(expected)
                        );
                        assert_eq!(font.get_or_shape(text, rtl, kern, || Err(())), Ok(expected));
                    }
                }
            }
        }
    }

    #[test]
    fn fonts_share_both_limits_and_release_their_own_lines_on_drop() {
        thread_local! { static BUDGET: RefCell<LineBudget<Arc<()>>> = const { RefCell::new(LineBudget::new()) }; }
        let fonts: Vec<_> = (0..3).map(|_| FontLines::new(&BUDGET)).collect();
        let shape = |font: &FontLines<Arc<()>>, text: &[u16]| {
            let line = font
                .get_or_shape(text, false, true, || Ok::<_, ()>(Arc::new(())))
                .unwrap();
            Arc::downgrade(&line)
        };
        let oldest = shape(&fonts[0], &[0]);
        for i in 1..=MAX_LINES {
            shape(&fonts[i % fonts.len()], &[i as u16]);
        }
        assert!(oldest.upgrade().is_none());
        let long = |i| vec![i; MAX_LINE_UNITS];
        let oldest = shape(&fonts[0], &long(0));
        for i in 1..=MAX_TEXT_UNITS / MAX_LINE_UNITS {
            shape(&fonts[i % fonts.len()], &long(i as u16));
        }
        assert!(oldest.upgrade().is_none());
        assert!(
            shape(&fonts[0], &vec![1; MAX_LINE_UNITS + 1])
                .upgrade()
                .is_none()
        );
        let live: Vec<_> = fonts.iter().map(|font| shape(font, &[0xd800])).collect();
        assert!(live.iter().all(|line| line.upgrade().is_some()));
        drop(fonts);
        assert!(live.iter().all(|line| line.upgrade().is_none()));
    }

    #[test]
    fn clear_and_shrink_evict_across_all_live_fonts() {
        thread_local! { static BUDGET: RefCell<LineBudget<Arc<()>>> = const { RefCell::new(LineBudget::new()) }; }
        let fonts = [FontLines::new(&BUDGET), FontLines::new(&BUDGET)];
        let mut refs = Vec::new();
        for i in 0..MAX_LINES {
            let line = fonts[i % 2]
                .get_or_shape(&[i as u16], false, true, || Ok::<_, ()>(Arc::new(())))
                .unwrap();
            refs.push(Arc::downgrade(&line));
        }
        // Soft shrink (level 1) retains the newest 50%.
        let soft_evicted = BUDGET.with_borrow_mut(|budget| budget.shrink(1));
        assert_eq!(soft_evicted, MAX_LINES / 2);
        assert!(refs[..MAX_LINES / 2].iter().all(|r| r.upgrade().is_none()));
        assert!(refs[MAX_LINES / 2..].iter().all(|r| r.upgrade().is_some()));

        // Aggressive shrink (level 2) retains the newest 25%.
        let agg_evicted = BUDGET.with_borrow_mut(|budget| budget.shrink(2));
        assert_eq!(agg_evicted, MAX_LINES / 4);
        assert!(refs[..MAX_LINES * 3 / 4].iter().all(|r| r.upgrade().is_none()));
        assert!(refs[MAX_LINES * 3 / 4..].iter().all(|r| r.upgrade().is_some()));

        // Full clear removes every remaining cached line across all fonts.
        let cleared = BUDGET.with_borrow_mut(|budget| budget.clear());
        assert_eq!(cleared, MAX_LINES / 4);
        assert!(refs.iter().all(|r| r.upgrade().is_none()));
        assert_eq!(BUDGET.with_borrow_mut(|budget| budget.clear()), 0);
    }
}
