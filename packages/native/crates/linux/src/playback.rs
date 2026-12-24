//! What a media player should do next, without a type of the media library.
//!
//! The application says what it wants at any time and never waits. The pipeline carries out one step at a time and
//! reports its end, because it announces the end of a seek and of a pause with the same message. In between, only the
//! latest wish counts.

/// Something the pipeline does. The next one starts after `Player::done` or `Player::failed`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Step {
    /// Opens the source and stops at its first sample.
    Open,
    Run,
    Halt,
    /// Continues at a time, or where it is, at a rate.
    Seek { time: Option<f64>, rate: f64 },
}

#[derive(Clone, Debug, PartialEq)]
pub enum Status {
    Loading,
    Paused,
    Playing,
    Buffering,
    Ended,
    Error(String),
}

#[derive(Debug)]
pub struct Player {
    playing: bool,
    rate: f64,
    looping: bool,
    /// The time of the latest seek that has not started.
    seek: Option<Seek>,
    /// What the pipeline is doing.
    step: Option<Step>,
    /// The time of the application's seek that the pipeline is doing.
    target: Option<f64>,
    opened: bool,
    running: bool,
    running_rate: f64,
    /// The source delivers too slowly.
    starved: bool,
    /// The pipeline has nothing more to play.
    at_end: bool,
    error: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Seek {
    To(f64),
    /// Back to the start of a repeated source, which the application does not see as a seek.
    Repeat,
}

impl Default for Player {
    fn default() -> Self {
        Self {
            playing: false, rate: 1.0, looping: false, seek: None, step: None, target: None, opened: false,
            running: false, running_rate: 1.0, starved: false, at_end: false, error: None,
        }
    }
}

impl Player {
    pub fn play(&mut self) {
        if self.ended() {
            self.seek(0.0);
        }
        self.playing = true;
    }

    pub fn pause(&mut self) {
        self.playing = false;
    }

    pub fn seek(&mut self, time: f64) {
        self.seek = Some(Seek::To(time));
    }

    pub fn set_rate(&mut self, rate: f64) {
        self.rate = rate;
    }

    pub fn set_loop(&mut self, looping: bool) {
        self.looping = looping;
    }

    /// The step to start now, if any.
    pub fn next(&mut self) -> Option<Step> {
        if self.step.is_some() || self.error.is_some() {
            return None;
        }
        let run = self.playing && !self.starved;
        let step = if !self.opened {
            Step::Open
        } else if self.running && !run {
            // Before a seek, which would otherwise play a moment of its target.
            Step::Halt
        } else if self.seek.is_some() || self.rate != self.running_rate && !self.at_end {
            let time = match self.seek.take() {
                Some(Seek::To(time)) => {
                    self.target = Some(time);
                    Some(time)
                }
                Some(Seek::Repeat) => Some(0.0),
                None => None,
            };
            Step::Seek { time, rate: self.rate }
        } else if run && !self.running {
            Step::Run
        } else {
            return None;
        };
        self.step = Some(step);
        Some(step)
    }

    /// The pipeline has finished its step.
    pub fn done(&mut self) {
        match self.step.take() {
            Some(Step::Open) => self.opened = true,
            Some(Step::Run) => self.running = true,
            Some(Step::Halt) => self.running = false,
            Some(Step::Seek { rate, .. }) => {
                self.running_rate = rate;
                self.target = None;
                self.at_end = false;
            }
            None => {}
        }
    }

    /// The source cannot do the step, as a live stream cannot seek. It stays where it is, even if that is its end.
    pub fn refused(&mut self) {
        let at_end = self.at_end;
        self.done();
        self.at_end = at_end;
        if self.ended() {
            self.playing = false;
        }
    }

    pub fn starved(&mut self, starved: bool) {
        self.starved = starved;
    }

    /// The pipeline played its last sample. One that is seeking said so before it heard of the seek.
    pub fn end(&mut self) {
        if matches!(self.step, Some(Step::Seek { .. })) {
            return;
        }
        self.at_end = true;
        if self.seek.is_some() {
            return;
        }
        if self.looping {
            self.seek = Some(Seek::Repeat);
        } else {
            self.playing = false;
        }
    }

    fn ended(&self) -> bool {
        self.at_end && self.seek.is_none() && !matches!(self.step, Some(Step::Seek { .. }))
    }

    pub fn fail(&mut self, message: String) {
        // The first error is the cause of the others.
        self.error.get_or_insert(message);
    }

    pub fn status(&self) -> Status {
        if let Some(error) = &self.error {
            Status::Error(error.clone())
        } else if !self.opened {
            Status::Loading
        } else if self.ended() {
            Status::Ended
        } else if !self.playing {
            Status::Paused
        } else if self.running && !self.starved {
            Status::Playing
        } else {
            Status::Buffering
        }
    }

    /// Where a seek of the application goes, until the pipeline is there.
    pub fn seeking(&self) -> Option<f64> {
        match self.seek {
            Some(Seek::To(time)) => Some(time),
            _ => self.target,
        }
    }

    pub fn rate(&self) -> f64 {
        self.rate
    }

    pub fn looping(&self) -> bool {
        self.looping
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LENGTH: f64 = 10.0;

    /// A pipeline that does one step at a time and tells of it later.
    #[derive(Debug)]
    struct Pipeline {
        seekable: bool,
        step: Option<Step>,
        opened: bool,
        running: bool,
        at: f64,
        rate: f64,
        /// What it said and nobody has heard yet.
        said_end: bool,
        starved: bool,
    }

    impl Pipeline {
        fn start(&mut self, step: Step, player: &mut Player) {
            assert_eq!(self.step, None, "two steps at once");
            assert_eq!(step == Step::Open, !self.opened, "it opens first, and once");
            if matches!(step, Step::Seek { .. }) && !self.seekable {
                return player.refused();
            }
            self.step = Some(step);
        }

        fn advance(&mut self, player: &mut Player) {
            if std::mem::take(&mut self.said_end) {
                return player.end();
            }
            match self.step.take() {
                Some(Step::Open) => self.opened = true,
                Some(Step::Run) => self.running = true,
                Some(Step::Halt) => self.running = false,
                Some(Step::Seek { time, rate }) => {
                    // One that runs goes on at once.
                    let moment = if self.running { 0.25 } else { 0.0 };
                    self.at = (time.unwrap_or(self.at) + moment).min(LENGTH);
                    self.rate = rate;
                }
                None => {
                    if self.running && self.at < LENGTH {
                        self.at = (self.at + self.rate).min(LENGTH);
                        self.said_end = self.at == LENGTH;
                    }
                    return;
                }
            }
            player.done();
            // It plays nothing at its end, and says so again.
            self.said_end = self.running && self.at == LENGTH && !player.ended();
        }
    }

    fn random(state: &mut u64, below: u64) -> u64 {
        *state ^= *state << 13;
        *state ^= *state >> 7;
        *state ^= *state << 17;
        *state % below
    }

    #[test]
    fn the_pipeline_ends_up_where_the_latest_wishes_lead() {
        for seed in 1..=20_000u64 {
            let state = &mut seed.wrapping_mul(0x9e37_79b9_7f4a_7c15);
            let mut player = Player::default();
            let mut pipeline = Pipeline {
                seekable: random(state, 4) > 0, step: None, opened: false, running: false, at: 0.0, rate: 1.0,
                said_end: false, starved: false,
            };
            // What the user wants, and where a seek has to be exact because nothing played since.
            let (mut playing, mut sought) = (false, None);
            let mut history = Vec::new();
            for _ in 0..random(state, 24) {
                let action = random(state, 11);
                history.push(action);
                let ended = player.status() == Status::Ended;
                match action {
                    0 | 1 => {
                        (playing, sought) = (true, None);
                        player.play();
                    }
                    2 => {
                        playing = false;
                        player.pause();
                    }
                    3 => {
                        let time = random(state, 12) as f64;
                        player.seek(time);
                        assert_eq!(player.seeking(), Some(time));
                        assert_ne!(player.status(), Status::Ended);
                        sought = (!playing).then_some(time.min(LENGTH));
                    }
                    4 => player.set_rate(1.0 + random(state, 2) as f64),
                    5 => player.set_loop(random(state, 2) > 0),
                    6 => {
                        pipeline.starved = random(state, 2) > 0;
                        player.starved(pipeline.starved);
                    }
                    _ => pipeline.advance(&mut player),
                }
                if let Some(step) = player.next() {
                    pipeline.start(step, &mut player);
                }
                match player.status() {
                    Status::Ended => playing = false,
                    status => {
                        assert!(!ended || matches!(action, 0 | 1 | 3), "it ended, {history:?}");
                        assert!(status != Status::Playing || pipeline.running, "it does not play, {history:?}");
                    }
                }
            }

            // The user lets go. A repeated source never comes to rest, so only its last wishes are checked.
            for _ in 0..60 {
                while let Some(step) = player.next() {
                    pipeline.start(step, &mut player);
                }
                let quiet = pipeline.step.is_none() && !pipeline.said_end;
                if quiet && (!pipeline.running || player.looping()) {
                    break;
                }
                pipeline.advance(&mut player);
                playing &= player.status() != Status::Ended;
            }
            let context = format!("seed {seed}, {history:?}, {player:?}, {pipeline:?}");
            assert_eq!(player.seeking(), None, "{context}");
            assert_eq!(player.playing, playing, "{context}");
            assert_eq!(pipeline.running, playing && !pipeline.starved, "{context}");
            if pipeline.seekable && !player.at_end {
                assert_eq!(pipeline.rate, player.rate(), "{context}");
            }
            match player.status() {
                Status::Ended => assert!(pipeline.at == LENGTH && !(player.looping() && player.playing), "{context}"),
                Status::Playing => assert!(pipeline.running && pipeline.at < LENGTH, "{context}"),
                Status::Buffering => assert!(pipeline.starved, "{context}"),
                Status::Paused => {
                    if let (true, Some(time)) = (pipeline.seekable, sought) {
                        assert_eq!(pipeline.at, time, "{context}");
                    }
                }
                other => panic!("{other:?}, {context}"),
            }
        }
    }

    #[test]
    fn a_repeated_source_starts_again_unseen_and_one_that_cannot_ends() {
        let started = || {
            let mut player = Player::default();
            player.play();
            for step in [Step::Open, Step::Run] {
                assert_eq!(player.next(), Some(step));
                player.done();
            }
            player.set_loop(true);
            player.end();
            assert_eq!(player.next(), Some(Step::Seek { time: Some(0.0), rate: 1.0 }));
            player
        };
        let mut player = started();
        assert_eq!((player.status(), player.seeking()), (Status::Playing, None));
        player.done();
        assert_eq!((player.next(), player.status()), (None, Status::Playing));

        let mut player = started();
        player.refused();
        assert_eq!(player.status(), Status::Ended);
        assert_eq!(player.next(), Some(Step::Halt));
    }

    #[test]
    fn a_late_end_does_not_undo_a_seek() {
        let mut player = Player::default();
        player.play();
        while player.next().is_some() {
            player.done();
        }
        player.seek(3.0);
        assert_eq!(player.next(), Some(Step::Seek { time: Some(3.0), rate: 1.0 }));
        player.end();
        assert_eq!(player.seeking(), Some(3.0));
        player.done();
        assert_eq!((player.status(), player.seeking()), (Status::Playing, None));
    }

    #[test]
    fn the_first_error_stays_and_stops_everything() {
        let mut player = Player::default();
        player.play();
        player.next();
        player.fail("no decoder".into());
        player.fail("not negotiated".into());
        player.done();
        player.seek(1.0);
        assert_eq!((player.next(), player.status()), (None, Status::Error("no decoder".into())));
    }
}
