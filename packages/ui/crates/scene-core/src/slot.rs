//! A slot is a lookup hint. Only a matching full handle in the current dense
//! slice proves membership. Shrink, reorder and generation reuse need no sweep.

#[derive(Clone, Debug, Default)]
pub(crate) struct SlotIndex(Vec<u32>);

impl SlotIndex {
    #[inline]
    pub(crate) fn bind(&mut self, handle: u32, index: usize) {
        let slot = (handle >> 8) as usize;
        if slot >= self.0.len() {
            self.0.resize(slot + 1, u32::MAX);
        }
        self.0[slot] = index as u32;
    }

    /// Retained paint rows outlive their owners for damage computation.
    /// Revoke the lookup even if the generation wraps before the next draw.
    #[inline]
    pub(crate) fn unbind(&mut self, handle: u32) {
        if let Some(slot) = self.0.get_mut((handle >> 8) as usize) {
            *slot = u32::MAX;
        }
    }

    #[inline]
    pub(crate) fn find<T>(&self, handle: u32, rows: &[T], owner: impl FnOnce(&T) -> u32) -> Option<usize> {
        if handle == 0 {
            return None;
        }
        let index = *self.0.get((handle >> 8) as usize)? as usize;
        (owner(rows.get(index)?) == handle).then_some(index)
    }
}

/// Sparse scene sidecar. The scene releases every owned value before recycling
/// its slot. Only tables that have held values allocate a slot index.
pub struct NodeTable<T> {
    slots: SlotIndex,
    rows: Vec<(u32, T)>,
}

impl<T> Default for NodeTable<T> {
    fn default() -> Self {
        Self {
            slots: SlotIndex::default(),
            rows: Vec::new(),
        }
    }
}

impl<T> NodeTable<T> {
    #[inline]
    pub fn len(&self) -> usize {
        self.rows.len()
    }

    #[inline]
    pub fn is_empty(&self) -> bool {
        self.rows.is_empty()
    }

    #[inline]
    fn index(&self, handle: u32) -> Option<usize> {
        self.slots.find(handle, &self.rows, |row| row.0)
    }

    #[inline]
    pub fn get(&self, handle: &u32) -> Option<&T> {
        Some(&self.rows[self.index(*handle)?].1)
    }

    #[inline]
    pub fn get_mut(&mut self, handle: &u32) -> Option<&mut T> {
        let i = self.index(*handle)?;
        Some(&mut self.rows[i].1)
    }

    pub fn contains_key(&self, handle: &u32) -> bool {
        self.index(*handle).is_some()
    }

    pub(crate) fn values(&self) -> impl Iterator<Item = &T> {
        self.rows.iter().map(|(_, value)| value)
    }

    pub(crate) fn values_mut(&mut self) -> impl Iterator<Item = &mut T> {
        self.rows.iter_mut().map(|(_, value)| value)
    }

    pub(crate) fn insert(&mut self, handle: u32, value: T) {
        if let Some(i) = self.index(handle) {
            self.rows[i].1 = value;
        } else {
            self.slots.bind(handle, self.rows.len());
            self.rows.push((handle, value));
        }
    }

    pub(crate) fn remove(&mut self, handle: &u32) -> Option<T> {
        let i = self.index(*handle)?;
        self.slots.unbind(*handle);
        let (_, value) = self.rows.swap_remove(i);
        if let Some((moved, _)) = self.rows.get(i) {
            self.slots.bind(*moved, i);
        }
        Some(value)
    }

    pub(crate) fn retain(&mut self, mut keep: impl FnMut(u32, &mut T) -> bool, mut on_remove: impl FnMut(u32, T)) {
        let mut i = 0;
        while i < self.rows.len() {
            let handle = self.rows[i].0;
            if keep(handle, &mut self.rows[i].1) {
                i += 1;
            } else {
                self.slots.unbind(handle);
                let (_, value) = self.rows.swap_remove(i);
                if let Some((moved, _)) = self.rows.get(i) {
                    self.slots.bind(*moved, i);
                }
                on_remove(handle, value);
            }
        }
    }

    pub(crate) fn clear(&mut self) {
        for &(handle, _) in &self.rows {
            self.slots.unbind(handle);
        }
        self.rows.clear();
    }
}
