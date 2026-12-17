//! 任务状态机与队列：`queued → running → succeeded / failed / cancelled`。
//!
//! 队列放在内核里而不是桌面层，是要让它**能被测试**：
//! 「最多同时跑几个」「取消排队项立即生效」「取消运行项的结果被丢弃」
//! 这些规则出错时只会在界面上表现为奇怪的状态，很难靠肉眼发现。

use crate::ImageJobRequest;

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum JobStatus {
    Queued,
    Running,
    Succeeded,
    Failed(String),
    Cancelled,
}

impl JobStatus {
    pub fn label(&self) -> &'static str {
        match self {
            Self::Queued => "排队中",
            Self::Running => "正在生成",
            Self::Succeeded => "已完成",
            Self::Failed(_) => "失败",
            Self::Cancelled => "已取消",
        }
    }

    /// 还在占着并发名额的阶段。
    pub fn is_active(&self) -> bool {
        matches!(self, Self::Queued | Self::Running)
    }
}

#[derive(Clone, Debug)]
pub struct Job {
    pub id: String,
    pub request: ImageJobRequest,
    pub status: JobStatus,
    /// 用户点过取消。排队项立即变 `Cancelled`；运行项的请求拦不住，
    /// 结果回来时按这个标记丢弃。
    pub cancel_requested: bool,
}

/// 队列。`max_concurrent` 是同时执行上限，`max_history` 是保留条数上限。
pub struct JobQueue {
    jobs: Vec<Job>,
    max_concurrent: usize,
    max_history: usize,
}

impl JobQueue {
    pub fn new(max_concurrent: usize, max_history: usize) -> Self {
        Self {
            jobs: Vec::new(),
            max_concurrent: max_concurrent.max(1),
            max_history: max_history.max(1),
        }
    }

    pub fn jobs(&self) -> &[Job] {
        &self.jobs
    }

    pub fn is_empty(&self) -> bool {
        self.jobs.is_empty()
    }

    /// 入队并返回任务 id。**不**启动执行 —— 执行由 [`Self::take_runnable`] 决定。
    pub fn enqueue(&mut self, request: ImageJobRequest) -> String {
        let id = uuid::Uuid::new_v4().simple().to_string();
        self.jobs.push(Job {
            id: id.clone(),
            request,
            status: JobStatus::Queued,
            cancel_requested: false,
        });
        self.trim_history();
        id
    }

    pub fn running_count(&self) -> usize {
        self.jobs
            .iter()
            .filter(|job| job.status == JobStatus::Running)
            .count()
    }

    pub fn active_count(&self) -> usize {
        self.jobs
            .iter()
            .filter(|job| job.status.is_active())
            .count()
    }

    pub fn busy(&self) -> bool {
        self.active_count() > 0
    }

    /// 取出一个可以开始执行的任务（标记为 `Running` 后返回它的副本）。
    /// 并发已满或没有排队项时返回 `None`。
    pub fn take_runnable(&mut self) -> Option<Job> {
        // 取消掉的排队项立即落定，不占名额。
        for job in self.jobs.iter_mut() {
            if job.status == JobStatus::Queued && job.cancel_requested {
                job.status = JobStatus::Cancelled;
            }
        }
        if self.running_count() >= self.max_concurrent {
            return None;
        }
        let index = self
            .jobs
            .iter()
            .position(|job| job.status == JobStatus::Queued)?;
        self.jobs[index].status = JobStatus::Running;
        Some(self.jobs[index].clone())
    }

    /// 结果到达、准备落盘之前调用。返回 `true` 表示应当继续落盘，
    /// 返回 `false` 表示这个结果要丢弃（已取消）。
    pub fn begin_finish(&mut self, id: &str) -> bool {
        let Some(job) = self.jobs.iter_mut().find(|job| job.id == id) else {
            return false;
        };
        if job.cancel_requested || job.status == JobStatus::Cancelled {
            job.status = JobStatus::Cancelled;
            return false;
        }
        true
    }

    pub fn mark_succeeded(&mut self, id: &str) {
        if let Some(job) = self.jobs.iter_mut().find(|job| job.id == id) {
            job.status = JobStatus::Succeeded;
        }
    }

    pub fn mark_failed(&mut self, id: &str, reason: impl Into<String>) {
        if let Some(job) = self.jobs.iter_mut().find(|job| job.id == id) {
            job.status = JobStatus::Failed(reason.into());
        }
    }

    /// 取消：排队项立即 `Cancelled`；运行项只打标记，等结果回来丢弃。
    pub fn cancel(&mut self, id: &str) {
        if let Some(job) = self.jobs.iter_mut().find(|job| job.id == id) {
            job.cancel_requested = true;
            if job.status == JobStatus::Queued {
                job.status = JobStatus::Cancelled;
            }
        }
    }

    /// 只清掉已经结束的任务，进行中的保留。
    pub fn clear_finished(&mut self) {
        self.jobs.retain(|job| job.status.is_active());
    }

    /// 超出保留上限时，从最早的已结束任务开始裁，绝不动进行中的。
    fn trim_history(&mut self) {
        while self.jobs.len() > self.max_history {
            let Some(index) = self.jobs.iter().position(|job| !job.status.is_active()) else {
                break;
            };
            self.jobs.remove(index);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{AspectRatio, ImageOperation};

    fn request(prompt: &str) -> ImageJobRequest {
        ImageJobRequest {
            operation: ImageOperation::Generate,
            prompt: prompt.to_owned(),
            source_image: None,
            source_images: Vec::new(),
            mask_image: None,
            negative_prompt: None,
            preferred_provider_id: None,
            aspect_ratio: AspectRatio::Landscape,
            width: 1024,
            height: 683,
            count: 1,
        }
    }

    #[test]
    fn enqueue_starts_queued_not_running() {
        let mut queue = JobQueue::new(1, 8);
        queue.enqueue(request("a"));
        assert_eq!(queue.jobs()[0].status, JobStatus::Queued);
        assert!(queue.busy());
    }

    #[test]
    fn concurrency_limit_is_respected() {
        let mut queue = JobQueue::new(1, 8);
        queue.enqueue(request("a"));
        queue.enqueue(request("b"));
        assert!(queue.take_runnable().is_some());
        // 一个已经在跑，上限 1：第二个不能启动。
        assert!(queue.take_runnable().is_none());
        assert_eq!(queue.running_count(), 1);
    }

    #[test]
    fn second_job_runs_after_first_completes() {
        let mut queue = JobQueue::new(1, 8);
        let first = queue.enqueue(request("a"));
        let second = queue.enqueue(request("b"));
        let started = queue.take_runnable().expect("first should start");
        assert_eq!(started.id, first);
        queue.mark_succeeded(&first);
        let next = queue.take_runnable().expect("second should start now");
        assert_eq!(next.id, second);
    }

    #[test]
    fn cancelling_queued_job_never_runs() {
        let mut queue = JobQueue::new(1, 8);
        let first = queue.enqueue(request("a"));
        let second = queue.enqueue(request("b"));
        queue.cancel(&second);
        assert_eq!(queue.jobs()[1].status, JobStatus::Cancelled);
        queue.take_runnable();
        queue.mark_succeeded(&first);
        // 取消过的排队项不会再被取出来执行。
        assert!(queue.take_runnable().is_none());
    }

    #[test]
    fn cancelling_running_job_discards_result() {
        let mut queue = JobQueue::new(1, 8);
        let id = queue.enqueue(request("a"));
        queue.take_runnable();
        queue.cancel(&id);
        // 结果到了也不该落盘。
        assert!(!queue.begin_finish(&id));
        assert_eq!(queue.jobs()[0].status, JobStatus::Cancelled);
    }

    #[test]
    fn history_trimming_keeps_active_jobs() {
        let mut queue = JobQueue::new(1, 2);
        let running = queue.enqueue(request("keep"));
        queue.take_runnable();
        for index in 0..5 {
            let id = queue.enqueue(request(&format!("done-{index}")));
            queue.mark_succeeded(&id);
        }
        assert!(
            queue.jobs().len() <= 2,
            "历史条数应被裁剪：{}",
            queue.jobs().len()
        );
        assert!(
            queue.jobs().iter().any(|job| job.id == running),
            "进行中的任务不能被裁掉"
        );
    }

    #[test]
    fn failed_job_carries_reason() {
        let mut queue = JobQueue::new(1, 8);
        let id = queue.enqueue(request("a"));
        queue.take_runnable();
        assert!(queue.begin_finish(&id));
        queue.mark_failed(&id, "服务商返回 502");
        match &queue.jobs()[0].status {
            JobStatus::Failed(reason) => assert_eq!(reason, "服务商返回 502"),
            other => panic!("期望 Failed，实际 {other:?}"),
        }
    }

    #[test]
    fn clear_finished_keeps_running() {
        let mut queue = JobQueue::new(1, 8);
        let running = queue.enqueue(request("running"));
        let done = queue.enqueue(request("done"));
        queue.take_runnable();
        queue.mark_succeeded(&done);
        queue.clear_finished();
        assert_eq!(queue.jobs().len(), 1);
        assert_eq!(queue.jobs()[0].id, running);
    }
}
