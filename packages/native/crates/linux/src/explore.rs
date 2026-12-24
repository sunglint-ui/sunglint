//! Walks every state of a model, for tests: no step may break a rule, and every state can settle.

use std::collections::HashMap;
use std::hash::Hash;

pub(crate) trait Model: Clone + Eq + Hash {
    /// Steps nobody has to take. A state that needs one of these to settle is stuck.
    const OPTIONAL: &'static [&'static str];

    /// Every state one step away, with the name of the step.
    fn next(&self) -> Result<Vec<(&'static str, Self)>, String>;

    /// The user sees what they asked for.
    fn settled(&self) -> bool;

    fn step(
        &self, out: &mut Vec<(&'static str, Self)>, name: &'static str, change: impl FnOnce(&mut Self) -> Result<(), String>,
    ) -> Result<(), String> {
        let mut next = self.clone();
        change(&mut next).map_err(|error| format!("{name}: {error}"))?;
        out.push((name, next));
        Ok(())
    }
}

#[derive(Debug)]
pub(crate) struct Explored {
    pub states: usize,
    /// Steps from the start to a state that can never settle.
    pub stuck: Option<Vec<&'static str>>,
}

pub(crate) fn explore<M: Model>(start: M) -> Result<Explored, String> {
    let mut index = HashMap::from([(start.clone(), 0usize)]);
    let mut models = vec![start];
    let mut origin: Vec<Option<(usize, &'static str)>> = vec![None];
    let mut before: Vec<Vec<usize>> = vec![Vec::new()];
    let trace = |origin: &[Option<(usize, &'static str)>], mut at: usize| {
        let mut steps = Vec::new();
        while let Some((from, name)) = origin[at] {
            steps.push(name);
            at = from;
        }
        steps.reverse();
        steps
    };
    let mut at = 0;
    while at < models.len() {
        let next = models[at].next().map_err(|error| format!("{error}\nafter {:#?}", trace(&origin, at)))?;
        for (name, model) in next {
            let to = *index.entry(model.clone()).or_insert_with(|| {
                models.push(model);
                origin.push(Some((at, name)));
                before.push(Vec::new());
                models.len() - 1
            });
            if !M::OPTIONAL.contains(&name) {
                before[to].push(at);
            }
        }
        at += 1;
    }
    let mut settles: Vec<bool> = models.iter().map(M::settled).collect();
    let mut queue: Vec<usize> = (0..models.len()).filter(|&at| settles[at]).collect();
    while let Some(at) = queue.pop() {
        for &from in &before[at] {
            if !std::mem::replace(&mut settles[from], true) {
                queue.push(from);
            }
        }
    }
    let stuck = settles.iter().position(|settles| !settles).map(|at| trace(&origin, at));
    Ok(Explored { states: models.len(), stuck })
}
