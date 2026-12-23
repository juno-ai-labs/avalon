// docs:start
use rally::types::{CompactRequest, CreateResponseRequest, Message, Participant};
// docs:end

#[tokio::main]
async fn main() -> Result<(), rally::Error> {
    // docs:start
    let client = rally::Client::from_env()?;
    let model = "deepseek/deepseek-v4.1-flash-1214";
    let participants = vec![Participant::new("p_maya", "Maya"), Participant::new("p_theo", "Theo")];

    let compacted = client
        .responses()
        .compact(&CompactRequest {
            participants: Some(participants.clone()),
            ..CompactRequest::new(
                model,
                vec![
                    Message::user("Atlas, we ship on Friday.").with_author("p_maya").into(),
                    Message::assistant("Noted: the release is on Friday.").into(),
                    Message::user("Atlas, what is left to do?").with_author("p_theo").into(),
                ],
            )
        })
        .await?;

    // One compaction item, then the unanswered messages.
    let response = client
        .responses()
        .create(&CreateResponseRequest {
            participants: Some(participants),
            ..CreateResponseRequest::new(model, compacted.output)
        })
        .await?;
    println!("{}", response.output_text());
    // docs:end
    Ok(())
}
