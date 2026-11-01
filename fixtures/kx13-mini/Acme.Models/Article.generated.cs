using CMS.DocumentEngine;

namespace CMS.DocumentEngine.Types.Acme
{
    /// <summary>Represents a content item of type Article.</summary>
    public partial class Article : TreeNode
    {
        public const string CLASS_NAME = "Acme.Article";

        public string ArticleTitle
        {
            get { return ValidationHelper.GetString(GetValue("ArticleTitle"), @""); }
            set { SetValue("ArticleTitle", value); }
        }
    }
}
